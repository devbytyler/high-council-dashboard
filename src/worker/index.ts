import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { computeStakeKpis, listWards, parseTempleFocusCsv } from "./dashboard.ts";
import { templeFocusCsv } from "./templeFocusCsv.ts";

type Bindings = {
	ALLOWED_EMAILS?: string;
	SESSION_SECRET?: string;
	GOOGLE_SHEET_CSV_URL?: string;
	TURNSTILE_SECRET?: string;
	TURNSTILE_HOSTNAMES?: string;
};

const SHEET_CACHE_TTL_MS = 60_000;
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
	Variables: { email: string };
}>();
const sessionCookie = "dashboard_session";
const sessionDuration = 24 * 60 * 60;

app.use("/api/*", async (c, next) => {
	c.header("Cache-Control", "no-store");
	if (!c.env.ALLOWED_EMAILS?.trim() || !c.env.SESSION_SECRET || c.env.SESSION_SECRET.length < 32) {
		return c.json({ error: "Access is not configured. Contact the administrator." }, 503);
	}
	if (c.req.method !== "GET" && c.req.header("Origin") !== new URL(c.req.url).origin) {
		return c.json({ error: "Request not permitted." }, 403);
	}
	await next();
});

function allowedEmails(value: string) {
	return value
		.split(",")
		.map((email) => email.trim().toLowerCase())
		.filter(Boolean);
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
	const email = (
		typeof body === "object" && body !== null && "email" in body && typeof body.email === "string"
			? body.email
			: ""
	)
		.trim()
		.toLowerCase();
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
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
	if (!allowedEmails(c.env.ALLOWED_EMAILS!).includes(email)) {
		return c.json({ error: "Unable to grant access with that email address." }, 403);
	}

	await setSignedCookie(
		c,
		sessionCookie,
		JSON.stringify({ email, expiresAt: Date.now() + sessionDuration * 1000 }),
		c.env.SESSION_SECRET!,
		{
			httpOnly: true,
			secure: new URL(c.req.url).protocol === "https:",
			sameSite: "Strict",
			path: "/",
			maxAge: sessionDuration,
		},
	);
	return c.json({ email });
});

app.post("/api/logout", (c) => {
	deleteCookie(c, sessionCookie, { path: "/" });
	return c.json({ success: true });
});

app.use("/api/*", async (c, next) => {
	const cookie = await getSignedCookie(c, c.env.SESSION_SECRET!, sessionCookie);
	let session: unknown;
	if (cookie) {
		try {
			session = JSON.parse(cookie);
		} catch {
			// Invalid session data is treated as signed out.
		}
	}
	if (
		typeof session === "object" &&
		session !== null &&
		"email" in session &&
		typeof session.email === "string" &&
		"expiresAt" in session &&
		typeof session.expiresAt === "number" &&
		session.expiresAt > Date.now() &&
		allowedEmails(c.env.ALLOWED_EMAILS!).includes(session.email)
	) {
		c.set("email", session.email);
		return next();
	}
	deleteCookie(c, sessionCookie, { path: "/" });
	return c.json({ error: "Enter an approved email address to continue." }, 401);
});

app.get("/api/session", (c) => c.json({ email: c.get("email") }));
app.get("/api/dashboard/kpis", async (c) => {
	let csvText: string;
	try {
		const bypassCache = c.req.query("refresh") === "1";
		csvText = await loadTempleFocusCsv(c.env.GOOGLE_SHEET_CSV_URL, bypassCache);
	} catch {
		return c.json({ error: "Unable to load data from Google Sheets." }, 502);
	}
	const records = parseTempleFocusCsv(csvText);
	const ward = c.req.query("ward")?.trim();
	if (ward && !listWards(records).includes(ward)) {
		return c.json({ error: "Unknown ward." }, 400);
	}
	return c.json(computeStakeKpis(records, ward || undefined));
});
app.get("/api/", (c) => c.json({ name: "Temple and Family History Dashboard" }));

export default app;
