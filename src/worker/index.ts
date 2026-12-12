import { Hono } from "hono";
import { createAuth, normalizeEmail } from "../lib/auth.ts";
import { isDescendant, isValidEmail, loadAccess } from "./access.ts";
import type { Access } from "./access.ts";
import { computeStakeKpis, parseTempleFocusCsv } from "./dashboard.ts";
import { templeFocusCsv } from "./templeFocusCsv.ts";

type Bindings = {
	AUTH_DB: D1Database;
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
	GOOGLE_SHEET_CSV_URL?: string;
	RESEND_API_KEY?: string;
	RESEND_FROM?: string;
	TURNSTILE_SECRET?: string;
	TURNSTILE_HOSTNAMES?: string;
};

const SHEET_CACHE_TTL_MS = 60_000;
const SEND_WINDOW_MS = 15 * 60_000;
const LINK_ERROR_PATH = "/?login=link";
const LINK_VERIFY_PATH = "/api/auth/magic-link/verify";
const LOGIN_ACKNOWLEDGMENT = { success: true };
let sheetCache: { url: string; csv: string; fetchedAt: number } | null = null;

export function clearSheetCache() {
	sheetCache = null;
}

async function loadTempleFocusCsv(csvUrl?: string, bypassCache = false): Promise<string> {
	const trimmedUrl = csvUrl?.trim();
	if (!trimmedUrl) {
		return templeFocusCsv;
	}

	const now = Date.now();
	if (
		!bypassCache &&
		sheetCache &&
		sheetCache.url === trimmedUrl &&
		now - sheetCache.fetchedAt < SHEET_CACHE_TTL_MS
	) {
		return sheetCache.csv;
	}

	const response = await fetch(trimmedUrl, { redirect: "follow" });
	if (!response.ok) {
		throw new Error(`Sheet request failed with status ${response.status}`);
	}
	const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
	const csv = await response.text();
	if (contentType.includes("text/html") || /^\s*<(?:!doctype|html)/i.test(csv)) {
		throw new Error("Sheet response was HTML instead of CSV (check sharing permissions).");
	}

	sheetCache = { url: trimmedUrl, csv, fetchedAt: now };
	return csv;
}

const app = new Hono<{
	Bindings: Bindings;
	Variables: {
		auth: ReturnType<typeof createAuth>;
		access: Access;
		email: string;
	};
}>();

app.use("/api/*", async (c, next) => {
	await next();
	c.header("Cache-Control", "no-store");
	if (c.req.path === LINK_VERIFY_PATH) c.header("Referrer-Policy", "no-referrer");
});

app.use("/api/*", async (c, next) => {
	const secret = c.env.BETTER_AUTH_SECRET?.trim();
	let origin = c.env.BETTER_AUTH_URL?.trim();
	if (!secret || secret.length < 32 || !origin || !c.env.AUTH_DB) {
		return c.json({ error: "Access is not configured. Contact the administrator." }, 503);
	}
	const requestUrl = new URL(c.req.url);
	if (requestUrl.origin !== origin && URL.canParse(origin)) {
		const configuredUrl = new URL(origin);
		if (
			configuredUrl.origin === origin &&
			configuredUrl.protocol === "http:" &&
			requestUrl.protocol === "http:" &&
			["localhost", "127.0.0.1", "[::1]"].includes(configuredUrl.hostname) &&
			requestUrl.hostname === configuredUrl.hostname
		) {
			origin = requestUrl.origin;
		}
	}
	if (
		requestUrl.origin !== origin ||
		(c.req.method !== "GET" && c.req.header("Origin") !== origin)
	) {
		return c.json({ error: "Request not permitted." }, 403);
	}
	c.set(
		"auth",
		createAuth({
			db: c.env.AUTH_DB,
			origin,
			secret,
			resendKey: c.env.RESEND_API_KEY?.trim(),
			resendFrom: c.env.RESEND_FROM?.trim(),
		}),
	);
	await next();
});

async function takeSendSlot(db: D1Database, key: string, bucket: number, limit: number) {
	const result = await db
		.prepare(
			`INSERT INTO login_limit (key, bucket, attempts) VALUES (?, ?, 1)
			 ON CONFLICT (key) DO UPDATE SET
			   attempts = CASE WHEN login_limit.bucket = excluded.bucket THEN attempts + 1 ELSE 1 END,
			   bucket = excluded.bucket
			 WHERE login_limit.bucket < excluded.bucket
			    OR (login_limit.bucket = excluded.bucket AND attempts < ?)
			 RETURNING attempts`,
		)
		.bind(key, bucket, limit)
		.first<number>("attempts");
	return result !== null;
}

async function verifyLoginChallenge(
	token: string,
	secret: string,
	hostnames: Set<string>,
	clientIp?: string,
) {
	const body = new URLSearchParams({ secret, response: token });
	if (clientIp) body.set("remoteip", clientIp);

	try {
		const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			signal: AbortSignal.timeout(10_000),
			body,
		});
		if (!response.ok) {
			console.error("Turnstile Siteverify HTTP error", response.status);
			return false;
		}
		const result: unknown = await response.json();
		return (
			typeof result === "object" &&
			result !== null &&
			"success" in result &&
			result.success === true &&
			"action" in result &&
			result.action === "login" &&
			"hostname" in result &&
			typeof result.hostname === "string" &&
			hostnames.has(result.hostname)
		);
	} catch {
		console.error("Turnstile Siteverify request failed or returned invalid JSON.");
		return false;
	}
}

app.post("/api/login", async (c) => {
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ error: "Provide a valid email address." }, 400);
	}
	const inputEmail =
		typeof body === "object" && body !== null && "email" in body && typeof body.email === "string"
			? body.email.trim()
			: "";
	const email = normalizeEmail(inputEmail);
	if (!isValidEmail(inputEmail) || !isValidEmail(email)) {
		return c.json({ error: "Provide a valid email address." }, 400);
	}
	const secret = c.env.TURNSTILE_SECRET?.trim();
	const hostnames = new Set(
		c.env.TURNSTILE_HOSTNAMES?.split(",")
			.map((hostname) => hostname.trim())
			.filter(Boolean),
	);
	if (!secret || hostnames.size === 0) {
		return c.json(
			{ error: "Browser verification is not configured. Contact the administrator." },
			503,
		);
	}
	const token =
		typeof body === "object" && body !== null && "cf-turnstile-response" in body
			? body["cf-turnstile-response"]
			: undefined;
	if (
		typeof token !== "string" ||
		token.length > 2048 ||
		!token.trim() ||
		!(await verifyLoginChallenge(token, secret, hostnames, c.req.header("CF-Connecting-IP")))
	) {
		return c.json({ error: "Browser verification failed. Please try again." }, 403);
	}
	if (!c.env.RESEND_API_KEY?.trim() || !c.env.RESEND_FROM?.trim()) {
		return c.json({ error: "Email delivery is not configured. Contact the administrator." }, 503);
	}

	const db = c.env.AUTH_DB;
	const bucket = Math.floor(Date.now() / SEND_WINDOW_MS);
	try {
		await db
			.prepare("DELETE FROM login_limit WHERE bucket < ?")
			.bind(bucket - 1)
			.run();
		const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
		if (!(await takeSendSlot(db, `ip:${ip}`, bucket, 20))) {
			const retryAfter = Math.max(
				1,
				Math.ceil(((bucket + 1) * SEND_WINDOW_MS - Date.now()) / 1000),
			);
			c.header("Retry-After", String(retryAfter));
			return c.json({ error: "Too many sign-in requests. Please try again later." }, 429);
		}
		const access = await loadAccess(db, email);
		if (!access.readable.size || !(await takeSendSlot(db, `email:${email}`, bucket, 3))) {
			return c.json(LOGIN_ACKNOWLEDGMENT);
		}
		await c.get("auth").api.signInMagicLink({
			headers: c.req.raw.headers,
			body: { email, callbackURL: "/", errorCallbackURL: LINK_ERROR_PATH },
		});
		return c.json(LOGIN_ACKNOWLEDGMENT);
	} catch {
		console.error("Dashboard sign-in link request failed.");
		return c.json({ error: "Unable to send a sign-in link. Please try again." }, 503);
	}
});

app.get(LINK_VERIFY_PATH, async (c) => {
	if (c.req.raw.method !== "GET") return c.body(null, 405);
	const token = c.req.query("token");
	const url = new URL(c.req.url);
	if (!token || token.length > 256) return c.redirect(`${LINK_ERROR_PATH}&error=INVALID_TOKEN`);
	url.search = new URLSearchParams({
		token,
		callbackURL: "/",
		errorCallbackURL: LINK_ERROR_PATH,
	}).toString();
	try {
		const response = await c.get("auth").handler(new Request(url, c.req.raw));
		if (response.status >= 500) {
			console.error("Dashboard sign-in link verification failed.");
			return c.redirect(`${LINK_ERROR_PATH}&error=UNAVAILABLE`);
		}
		return response;
	} catch {
		console.error("Dashboard sign-in link verification failed.");
		return c.redirect(`${LINK_ERROR_PATH}&error=UNAVAILABLE`);
	}
});

app.all("/api/auth/*", (c) => c.notFound());

app.post("/api/logout", async (c) => {
	const auth = c.get("auth");
	const headers = c.req.raw.headers;
	try {
		const response = await auth.api.signOut({ headers, asResponse: true });
		// Better Auth clears cookies even if deleting the stored session failed.
		if (response.ok && !(await auth.api.getSession({ headers, query: { disableRefresh: true } }))) {
			return response;
		}
	} catch {
		// Report storage failures rather than telling the browser that it signed out.
	}
	console.error("Dashboard session revocation failed.");
	return c.json({ error: "Unable to sign out. Please try again." }, 503);
});

app.use("/api/*", async (c, next) => {
	try {
		const { response: session, headers } = await c.get("auth").api.getSession({
			headers: c.req.raw.headers,
			returnHeaders: true,
		});
		if (session?.user.emailVerified && isValidEmail(session.user.email.trim())) {
			const access = await loadAccess(c.env.AUTH_DB, normalizeEmail(session.user.email));
			if (!access.readable.size) {
				return c.json({ error: "Sign in with an approved email address to continue." }, 401);
			}
			for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
			c.set("email", session.user.email);
			c.set("access", access);
		} else {
			return c.json({ error: "Sign in with an approved email address to continue." }, 401);
		}
	} catch {
		console.error("Dashboard session check failed.");
		return c.json({ error: "Unable to check access. Please try again." }, 503);
	}
	await next();
});

app.get("/api/session", (c) =>
	c.json({
		email: c.get("email"),
		assignedUnits: c
			.get("access")
			.units.filter((unit) => unit.assigned)
			.map((unit) => ({ id: unit.id, name: unit.name })),
	}),
);
app.get("/api/dashboard/kpis", async (c) => {
	let csvText: string;
	try {
		const bypassCache = c.req.query("refresh") === "1";
		csvText = await loadTempleFocusCsv(c.env.GOOGLE_SHEET_CSV_URL, bypassCache);
	} catch {
		return c.json({ error: "Unable to load data from Google Sheets." }, 502);
	}
	try {
		const access = c.get("access");
		const byId = new Map(access.units.map((unit) => [unit.id, unit]));
		const leafByName = new Map(access.leaves.map((unit) => [unit.name, unit]));
		const records = parseTempleFocusCsv(csvText);
		if (records.some((record) => !leafByName.has(record.ward))) {
			console.error("Dashboard spreadsheet contains an unmapped ward.");
			return c.json(
				{
					error: "A spreadsheet ward does not match a configured unit. Contact the administrator.",
				},
				503,
			);
		}
		const unitParam = c.req.query("unit");
		const wardParam = c.req.query("ward");
		const selected = unitParam
			? access.units.find((unit) => String(unit.id) === unitParam)
			: wardParam
				? leafByName.get(wardParam.trim())
				: access.root;
		if (!selected || !access.visible.has(selected.id)) {
			return c.json({ error: "Unknown or inaccessible unit." }, 400);
		}
		const selectedRecords = records.filter((record) =>
			isDescendant(leafByName.get(record.ward)!, selected.id, byId),
		);
		const kpis = computeStakeKpis(selectedRecords);
		const units = access.units
			.filter((unit) => access.visible.has(unit.id))
			.map((unit) => ({ id: unit.id, name: unit.name }));
		const wards = access.leaves
			.filter((unit) => access.readable.has(unit.id))
			.map((unit) => unit.name)
			.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
		const { people, ...summary } = kpis;
		const assignments = access.readable.has(selected.id)
			? (
					await c.env.AUTH_DB.prepare(
						`SELECT c.title AS calling, a.email
						 FROM assignment a JOIN calling c ON c.id = a.calling_id
						 WHERE a.unit_id = ?
						 ORDER BY c.title COLLATE NOCASE, a.email COLLATE NOCASE`,
					)
						.bind(selected.id)
						.all<{ calling: string; email: string }>()
				).results
			: undefined;
		return c.json({
			...summary,
			scope: selected.name,
			selectedWard: access.leaves.includes(selected) ? selected.name : null,
			wards,
			units,
			selectedUnit: selected.id,
			...(assignments !== undefined ? { people, assignments } : {}),
		});
	} catch {
		console.error("Dashboard unit or spreadsheet configuration is invalid.");
		return c.json(
			{ error: "Dashboard data is not configured correctly. Contact the administrator." },
			503,
		);
	}
});
app.get("/api/", (c) => c.json({ name: "Temple and Family History Dashboard" }));

export default app;
