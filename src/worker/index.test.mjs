import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import { getPlatformProxy } from "wrangler";
import app, { clearSheetCache } from "./index.ts";
import { loadAccess } from "./access.ts";
import { computeStakeKpis, parseTempleFocusCsv } from "./dashboard.ts";

const origin = "https://dashboard.example";
const env = {
	BETTER_AUTH_SECRET: "test-only-secret-that-is-at-least-32-characters",
	BETTER_AUTH_URL: origin,
	RESEND_API_KEY: "test-only-resend-key",
	RESEND_FROM: "sign-in@dashboard.example",
	TURNSTILE_SECRET: "test-only-turnstile-secret",
	TURNSTILE_HOSTNAMES: " dashboard.example ",
};
const siteverifyUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const resendUrl = "https://api.resend.com/emails";
const sessionDuration = 90 * 24 * 60 * 60;
const tokenField = "cf-turnstile-response";
const token = "test-turnstile-token";
const approvedChallenge = { success: true, action: "login", hostname: "dashboard.example" };
let platform;
let mails;

async function applyMigration(db, file) {
	const migration = await readFile(new URL(`../../migrations/${file}`, import.meta.url), "utf8");
	await db.batch(
		migration
			.split(";")
			.map((sql) => sql.trim())
			.filter(Boolean)
			.map((sql) => db.prepare(sql)),
	);
}

test("Cloudflare routes API navigations through the Worker before the SPA fallback", async () => {
	const config = JSON.parse(
		await readFile(new URL("../../wrangler.json", import.meta.url), "utf8"),
	);
	assert.ok(config.assets.run_worker_first?.includes("/api/*"));
});

test("global calling migration preserves assignments and rejects conflicting permissions", async () => {
	const isolated = await getPlatformProxy({ persist: false, envFiles: [".dev.vars.example"] });
	const db = isolated.env.AUTH_DB;
	try {
		await applyMigration(db, "0002_access.sql");
		await db.batch([
			db.prepare(
				"INSERT INTO unit (id, name, parent_id) VALUES (1, 'Stake', NULL), (2, '1st', 1), (3, '2nd', 1)",
			),
			db.prepare(
				"INSERT INTO calling (id, unit_id, title, can_manage) VALUES (1, 2, 'Bishop', 1), (2, 3, 'Bishop', 0), (3, 1, 'Vacant', 0)",
			),
			db.prepare(
				"INSERT INTO assignment (id, calling_id, email) VALUES (10, 1, 'person@example.com'), (11, 2, 'person@example.com')",
			),
		]);
		await assert.rejects(applyMigration(db, "0003_global_callings.sql"));
		assert.equal(await db.prepare("SELECT count(*) AS n FROM calling").first("n"), 3);
		assert.equal(await db.prepare("SELECT count(*) AS n FROM assignment").first("n"), 2);
		await db.prepare("UPDATE calling SET can_manage = 1 WHERE id = 2").run();
		await applyMigration(db, "0003_global_callings.sql");
		assert.deepEqual(
			(await db.prepare("SELECT id, title, can_manage FROM calling ORDER BY id").all()).results,
			[
				{ id: 1, title: "Bishop", can_manage: 1 },
				{ id: 3, title: "Vacant", can_manage: 0 },
			],
		);
		assert.deepEqual(
			(await db.prepare("SELECT id, calling_id, unit_id, email FROM assignment ORDER BY id").all())
				.results,
			[
				{ id: 10, calling_id: 1, unit_id: 2, email: "person@example.com" },
				{ id: 11, calling_id: 1, unit_id: 3, email: "person@example.com" },
			],
		);
		await assert.rejects(
			db
				.prepare(
					"INSERT INTO assignment (calling_id, unit_id, email) VALUES (1, 999, 'other@example.com')",
				)
				.run(),
		);
		await assert.rejects(
			db
				.prepare(
					"INSERT INTO assignment (calling_id, unit_id, email) VALUES (999, 2, 'other@example.com')",
				)
				.run(),
		);
	} finally {
		await isolated.dispose();
	}
});

before(async () => {
	platform = await getPlatformProxy({ persist: false, envFiles: [".dev.vars.example"] });
	env.AUTH_DB = platform.env.AUTH_DB;
	for (const file of ["0001_auth.sql", "0002_access.sql", "0003_global_callings.sql"]) {
		await applyMigration(env.AUTH_DB, file);
	}
});

after(async () => platform?.dispose());

beforeEach(async ({ mock }) => {
	await env.AUTH_DB.prepare("UPDATE unit SET parent_id = NULL").run();
	await env.AUTH_DB.batch(
		[
			"assignment",
			"calling",
			"unit",
			"session",
			"account",
			"user",
			"verification",
			"login_limit",
		].map((table) => env.AUTH_DB.prepare(`DELETE FROM "${table}"`)),
	);
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("INSERT INTO unit (id, name) VALUES (1, 'Stake')"),
		...["1st", "2nd", "3rd", "4th", "5th", "6th", "9th"].map((name, i) =>
			env.AUTH_DB.prepare("INSERT INTO unit (id, name, parent_id) VALUES (?, ?, 1)").bind(
				i + 2,
				name,
			),
		),
		env.AUTH_DB.prepare("INSERT INTO calling (id, title, can_manage) VALUES (1, 'President', 1)"),
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (1, 1, 'member@example.com'), (1, 1, 'second@example.com')",
		),
	]);
	mails = [];
	mock.method(globalThis, "fetch", async (url, options) => {
		if (url === siteverifyUrl) return Response.json(approvedChallenge);
		assert.equal(url, resendUrl);
		assert.equal(options.headers.Authorization, `Bearer ${env.RESEND_API_KEY}`);
		mails.push(JSON.parse(options.body));
		return Response.json({ id: "fake-email" });
	});
});

function request(
	path,
	{
		method = "GET",
		cookie,
		body,
		requestOrigin = origin,
		ip = "192.0.2.1",
		fromEmail = false,
	} = {},
	bindings = env,
) {
	return app.request(
		new URL(path, origin),
		{
			method,
			headers: {
				...(fromEmail ? { "Sec-Fetch-Site": "cross-site" } : { Origin: requestOrigin }),
				"CF-Connecting-IP": ip,
				...(cookie ? { Cookie: cookie } : {}),
				...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			},
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		},
		bindings,
	);
}

function requestLink(email = " MEMBER@Example.com ", ip) {
	return request("/api/login", {
		method: "POST",
		body: { email, [tokenField]: token },
		ip,
	});
}

function latestLink() {
	return new URL(mails.at(-1).text.match(/https:\/\/\S+/)[0]);
}

function sessionCookie(response) {
	return response.headers
		.getSetCookie()
		.find((value) => value.startsWith("__Secure-dashboard.session_token="));
}

async function login() {
	assert.equal((await requestLink()).status, 200);
	const redeemed = await request(latestLink());
	assert.equal(redeemed.headers.get("location"), `${origin}/`);
	return sessionCookie(redeemed).split(";")[0];
}

test("requesting a sign-in link does not start a session; redeeming it does", async () => {
	const response = await requestLink();
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { success: true });
	assert.equal(response.headers.get("set-cookie"), null);
	assert.equal((await request("/api/session")).status, 401);
	assert.equal(mails[0].to, "member@example.com");
	assert.equal(mails[0].from, env.RESEND_FROM);

	const link = latestLink();
	assert.equal(link.origin, origin);
	assert.equal(link.searchParams.has("errorCallbackURL"), false);
	const stored = await env.AUTH_DB.prepare("SELECT identifier FROM verification").first(
		"identifier",
	);
	assert.ok(!stored.includes(link.searchParams.get("token")));
	link.searchParams.set("callbackURL", "https://other.example");
	assert.equal((await request(link, { method: "HEAD" })).status, 405);
	const redeemed = await request(link, { fromEmail: true });
	assert.equal(redeemed.headers.get("location"), `${origin}/`);
	assert.equal(redeemed.headers.get("cache-control"), "no-store");
	assert.equal(redeemed.headers.get("referrer-policy"), "no-referrer");
	const setCookie = sessionCookie(redeemed);
	for (const attribute of ["HttpOnly", "Secure", "SameSite=Lax", `Max-Age=${sessionDuration}`]) {
		assert.ok(setCookie.includes(attribute));
	}
	const cookie = setCookie.split(";")[0];
	const session = await request("/api/session", { cookie });
	assert.deepEqual(await session.json(), {
		email: "member@example.com",
		assignedUnits: [{ id: 1, name: "Stake" }],
	});
	assert.equal(session.headers.get("cache-control"), "no-store");
	assert.equal((await request("/api/", { cookie })).status, 200);
	assert.equal((await request("/api/dashboard/kpis")).status, 401);
});

test("unapproved addresses get the same acknowledgment without sending a link", async () => {
	for (const [email, status] of [
		["stranger@example.com", 200],
		["member@example.com.evil", 200],
		["invalid", 400],
		["K@example.com", 400],
		["", 400],
		[null, 400],
	]) {
		const response = await requestLink(email);
		assert.equal(response.status, status);
		assert.equal(response.headers.get("set-cookie"), null);
		if (status === 200) assert.deepEqual(await response.json(), { success: true });
	}
	assert.equal(mails.length, 0);
	assert.equal(
		await env.AUTH_DB.prepare("SELECT count(*) AS total FROM verification").first("total"),
		0,
	);
	assert.equal(
		(
			await request("/api/auth/sign-in/magic-link", {
				method: "POST",
				body: { email: "stranger@example.com" },
			})
		).status,
		404,
	);
	const malformed = await app.request(
		`${origin}/api/login`,
		{
			method: "POST",
			headers: { Origin: origin },
			body: "{",
		},
		env,
	);
	assert.equal(malformed.status, 400);
});

test("unit permissions combine while ancestor summaries exclude sibling details", async () => {
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("DELETE FROM assignment WHERE email = 'member@example.com'"),
		env.AUTH_DB.prepare(
			"INSERT INTO calling (id, title, can_manage) VALUES (2, 'Bishop', 1), (3, 'Consultant', 0)",
		),
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (2, 2, 'member@example.com')",
		),
	]);
	const cookie = await login();
	assert.deepEqual((await (await request("/api/session", { cookie })).json()).assignedUnits, [
		{ id: 2, name: "1st" },
	]);
	const access = await loadAccess(env.AUTH_DB, "member@example.com");
	assert.deepEqual([...access.readable], [2]);
	assert.deepEqual([...access.manageable], [2]);
	const summary = await (await request("/api/dashboard/kpis", { cookie })).json();
	assert.equal(summary.totalPeople, 53);
	assert.equal("people" in summary, false);
	assert.deepEqual(summary.wards, ["1st"]);
	assert.deepEqual(summary.units, [
		{ id: 1, name: "Stake" },
		{ id: 2, name: "1st" },
	]);
	assert.equal((await request("/api/dashboard/kpis?unit=3", { cookie })).status, 400);
	const ward = await (await request("/api/dashboard/kpis?unit=2", { cookie })).json();
	assert.equal(ward.people.length, 5);
	assert.ok(ward.people.every((person) => person.ward === "1st"));
	await env.AUTH_DB.prepare(
		"INSERT INTO assignment (calling_id, unit_id, email) VALUES (3, 3, 'member@example.com')",
	).run();
	await env.AUTH_DB.prepare(
		"INSERT INTO assignment (calling_id, unit_id, email) VALUES (3, 2, 'member@example.com')",
	).run();
	assert.deepEqual((await (await request("/api/session", { cookie })).json()).assignedUnits, [
		{ id: 2, name: "1st" },
		{ id: 3, name: "2nd" },
	]);
	const combined = await loadAccess(env.AUTH_DB, "member@example.com");
	assert.deepEqual([...combined.readable], [2, 3]);
	assert.deepEqual([...combined.manageable], [2]);
	await env.AUTH_DB.prepare("DELETE FROM assignment WHERE calling_id = 2").run();
	await env.AUTH_DB.prepare("DELETE FROM assignment WHERE calling_id = 3 AND unit_id = 2").run();
	assert.equal((await request("/api/session", { cookie })).status, 200);
	assert.equal((await request("/api/dashboard/kpis?unit=2", { cookie })).status, 400);
	assert.equal((await request("/api/dashboard/kpis?unit=3", { cookie })).status, 200);
});

test("one shared calling grants permissions separately in each assigned unit", async () => {
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("DELETE FROM assignment WHERE email = 'member@example.com'"),
		env.AUTH_DB.prepare("INSERT INTO calling (id, title, can_manage) VALUES (2, 'Consultant', 0)"),
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (2, 2, 'member@example.com'), (2, 3, 'member@example.com')",
		),
	]);
	const access = await loadAccess(env.AUTH_DB, "member@example.com");
	assert.deepEqual(new Set(access.readable), new Set([2, 3]));
	assert.equal(access.manageable.size, 0);
	await env.AUTH_DB.prepare("UPDATE calling SET can_manage = 1 WHERE id = 2").run();
	const updated = await loadAccess(env.AUTH_DB, "member@example.com");
	assert.deepEqual(new Set(updated.manageable), new Set([2, 3]));
});

test("invalid hierarchy, spreadsheet mapping and database failures fail closed", async () => {
	const cookie = await login();
	await env.AUTH_DB.prepare("UPDATE unit SET name = '1st' WHERE id = 3").run();
	assert.equal((await request("/api/session", { cookie })).status, 503);
	await env.AUTH_DB.prepare("UPDATE unit SET name = '2nd' WHERE id = 3").run();
	await env.AUTH_DB.prepare("UPDATE unit SET parent_id = NULL WHERE id = 3").run();
	assert.equal((await request("/api/session", { cookie })).status, 503);
	await env.AUTH_DB.prepare("UPDATE unit SET parent_id = 1 WHERE id = 3").run();
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("UPDATE unit SET parent_id = 3 WHERE id = 2"),
		env.AUTH_DB.prepare("UPDATE unit SET parent_id = 2 WHERE id = 3"),
	]);
	assert.equal((await request("/api/session", { cookie })).status, 503);
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("UPDATE unit SET parent_id = 1 WHERE id = 2"),
		env.AUTH_DB.prepare("UPDATE unit SET parent_id = 1 WHERE id = 3"),
		env.AUTH_DB.prepare("UPDATE unit SET name = 'unmapped' WHERE id = 3"),
	]);
	const unmapped = await request("/api/dashboard/kpis", { cookie });
	assert.equal(unmapped.status, 503);
	assert.match((await unmapped.json()).error, /spreadsheet ward does not match a configured unit/i);
	assert.equal(
		(
			await request(
				"/api/session",
				{ cookie },
				{
					...env,
					AUTH_DB: {
						prepare() {
							throw new Error("storage failure");
						},
					},
				},
			)
		).status,
		503,
	);
});

test("D1 rejects invalid assignments and foreign keys", async () => {
	await assert.rejects(
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (1, 1, 'member@example.com')",
		).run(),
	);
	await assert.rejects(
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (1, 1, 'UPPER@example.com')",
		).run(),
	);
	await assert.rejects(
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (1, 1, 'é@example.com')",
		).run(),
	);
	await assert.rejects(
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (999, 1, 'missing@example.com')",
		).run(),
	);
});

test("nested assignments include descendants and expose only ancestor summaries", async () => {
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("INSERT INTO unit (id, name, parent_id) VALUES (10, 'District', 1)"),
		env.AUTH_DB.prepare("UPDATE unit SET parent_id = 10 WHERE id IN (2, 3)"),
		env.AUTH_DB.prepare("DELETE FROM assignment WHERE email = 'member@example.com'"),
		env.AUTH_DB.prepare("INSERT INTO calling (id, title, can_manage) VALUES (2, 'Leader', 1)"),
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (2, 10, 'member@example.com')",
		),
	]);
	const access = await loadAccess(env.AUTH_DB, "member@example.com");
	assert.deepEqual(new Set(access.readable), new Set([2, 3, 10]));
	assert.deepEqual(new Set(access.manageable), new Set([2, 3, 10]));
	const cookie = await login();
	const root = await (await request("/api/dashboard/kpis", { cookie })).json();
	assert.equal("people" in root, false);
	const district = await (await request("/api/dashboard/kpis?unit=10", { cookie })).json();
	assert.equal(district.people.length, 15);
	assert.ok(district.people.every((person) => ["1st", "2nd"].includes(person.ward)));
	assert.equal((await request("/api/dashboard/kpis?unit=4", { cookie })).status, 400);
});

test("an empty unit tree fails closed before sending a link", async () => {
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("DELETE FROM assignment"),
		env.AUTH_DB.prepare("DELETE FROM calling"),
		env.AUTH_DB.prepare("UPDATE unit SET parent_id = NULL"),
		env.AUTH_DB.prepare("DELETE FROM unit"),
	]);
	assert.equal((await requestLink()).status, 503);
	assert.equal(mails.length, 0);
});

test("D1 throttles excessive sends by address and excessive requests by client IP", async ({
	mock,
}) => {
	const now = Date.now();
	mock.method(Date, "now", () => now);
	for (let i = 0; i < 4; i++) {
		assert.equal((await requestLink("member@example.com", `192.0.2.${i + 1}`)).status, 200);
	}
	assert.equal(mails.length, 3);

	for (let i = 0; i < 19; i++) {
		assert.equal((await requestLink("stranger@example.com")).status, 200);
	}
	const throttled = await requestLink("second@example.com");
	assert.equal(throttled.status, 429);
	assert.ok(Number(throttled.headers.get("retry-after")) > 0);
	assert.equal(mails.length, 3);

	Date.now.mock.mockImplementation(() => now + 15 * 60_000);
	assert.equal((await requestLink("member@example.com")).status, 200);
	assert.equal(mails.length, 4);
});

test("a Resend failure returns an actionable error without marking the email sent", async () => {
	globalThis.fetch.mock.mockImplementation(async (url) =>
		url === siteverifyUrl ? Response.json(approvedChallenge) : new Response(null, { status: 403 }),
	);
	const response = await requestLink();
	assert.equal(response.status, 503);
	assert.match((await response.json()).error, /Unable to send a sign-in link/);
	assert.equal(response.headers.get("set-cookie"), null);
});

test("login rejects missing or oversized tokens and missing Turnstile configuration", async () => {
	for (const [status, responseToken, bindings] of [
		[403, undefined, env],
		[403, " ".repeat(20), env],
		[403, "a".repeat(2049), env],
		[503, token, { ...env, TURNSTILE_SECRET: "" }],
		[503, token, { ...env, TURNSTILE_HOSTNAMES: " , " }],
	]) {
		const response = await request(
			"/api/login",
			{ method: "POST", body: { email: "member@example.com", [tokenField]: responseToken } },
			bindings,
		);
		assert.equal(response.status, status);
		assert.equal(response.headers.get("set-cookie"), null);
	}
	assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("login rejects Siteverify replay, action mismatch, hostname mismatch and upstream failure", async () => {
	const failures = [
		Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] }),
		Response.json({ ...approvedChallenge, action: "signup" }),
		Response.json({ ...approvedChallenge, hostname: "unapproved.example" }),
		Response.json({ ...approvedChallenge, success: "true" }),
		new Response("Unavailable", { status: 503 }),
	];
	globalThis.fetch.mock.mockImplementation(async (url, options) => {
		assert.equal(url, siteverifyUrl);
		assert.equal(options.method, "POST");
		assert.equal(options.body.get("secret"), env.TURNSTILE_SECRET);
		assert.equal(options.body.get("response"), token);
		return failures.shift();
	});
	const failureCount = failures.length;
	for (let attempt = 0; attempt < failureCount; attempt++) {
		const response = await request("/api/login", {
			method: "POST",
			body: { email: "member@example.com", [tokenField]: token },
		});
		assert.equal(response.status, 403);
		assert.equal(response.headers.get("set-cookie"), null);
	}
	assert.equal(failures.length, 0);
});

test("missing, forged and revoked sessions cannot access protected routes", async () => {
	assert.equal((await request("/api/")).status, 401);
	assert.equal((await request("/api/session", { cookie: "dashboard_session=forged" })).status, 401);
	const cookie = await login();
	assert.equal(
		(
			await request("/api/session", {
				cookie: cookie.replace("session_token=", "session_token=x"),
			})
		).status,
		401,
	);
	await env.AUTH_DB.prepare("DELETE FROM assignment WHERE email = 'member@example.com'").run();
	assert.equal((await request("/api/session", { cookie })).status, 401);
	assert.equal(
		(
			await request(
				"/api/",
				{ cookie },
				{
					...env,
					BETTER_AUTH_SECRET: `${env.BETTER_AUTH_SECRET}-rotated`,
				},
			)
		).status,
		401,
	);
});

test("a valid legacy signed cookie cannot access the dashboard", async () => {
	const signer = new Hono();
	signer.get("/", async (c) => {
		await setSignedCookie(
			c,
			"dashboard_session",
			JSON.stringify({ email: "member@example.com", expiresAt: Date.now() + 10_000 }),
			env.BETTER_AUTH_SECRET,
		);
		return c.text("");
	});
	const cookie = (await signer.request(origin)).headers.get("set-cookie").split(";")[0];
	assert.equal((await request("/api/session", { cookie })).status, 401);
});

test("magic links are single-use under concurrent redemption and expire", async () => {
	await requestLink();
	const link = latestLink();
	const outcomes = await Promise.all([request(link), request(link)]);
	assert.equal(outcomes.filter((response) => sessionCookie(response)).length, 1);
	assert.equal(
		outcomes.filter((response) => response.headers.get("location")?.includes("INVALID_TOKEN"))
			.length,
		1,
	);
	assert.equal(sessionCookie(await request(link)), undefined);

	await requestLink();
	await env.AUTH_DB.prepare("UPDATE verification SET expiresAt = ?")
		.bind(new Date(Date.now() - 1_000).toISOString())
		.run();
	const expiredLink = latestLink();
	expiredLink.searchParams.set("errorCallbackURL", "https://other.example");
	const expired = await request(expiredLink);
	assert.equal(expired.headers.get("location"), `${origin}/?login=link&error=INVALID_TOKEN`);
	assert.equal(sessionCookie(expired), undefined);
});

test("removing an address after link delivery prevents a session from being issued", async () => {
	await requestLink();
	await env.AUTH_DB.prepare("DELETE FROM assignment WHERE email = 'member@example.com'").run();
	const revoked = await request(latestLink());
	assert.match(revoked.headers.get("location"), /[?&]error=/);
	assert.equal(sessionCookie(revoked), undefined);
	assert.equal(
		await env.AUTH_DB.prepare("SELECT count(*) AS total FROM session").first("total"),
		0,
	);
});

test("persistent sessions renew after use and stop working past their inactivity deadline", async () => {
	const cookie = await login();
	const earlierExpiry = new Date(Date.now() + (sessionDuration - 3_600) * 1_000).toISOString();
	await env.AUTH_DB.prepare("UPDATE session SET expiresAt = ?").bind(earlierExpiry).run();
	const renewed = await request("/api/session", { cookie });
	assert.equal(renewed.status, 200);
	assert.match(sessionCookie(renewed), new RegExp(`Max-Age=${sessionDuration}`));
	const newExpiry = await env.AUTH_DB.prepare("SELECT expiresAt FROM session").first("expiresAt");
	assert.ok(Date.parse(newExpiry) > Date.parse(earlierExpiry));

	await env.AUTH_DB.prepare("UPDATE session SET expiresAt = ?")
		.bind(new Date(Date.now() - 1_000).toISOString())
		.run();
	assert.equal((await request("/api/session", { cookie })).status, 401);
});

test("configuration fails closed and cross-origin state changes are denied", async () => {
	for (const bindings of [
		{},
		{ ...env, BETTER_AUTH_SECRET: "short" },
		{ ...env, BETTER_AUTH_URL: "" },
	]) {
		assert.equal((await request("/api/", {}, bindings)).status, 503);
	}
	for (const path of ["/api/login", "/api/logout"]) {
		assert.equal(
			(
				await request(path, {
					method: "POST",
					requestOrigin: "https://other.example",
					body: { email: "member@example.com" },
				})
			).status,
			403,
		);
	}
});

test("logout clears the browser session cookie and revokes it in D1", async () => {
	const cookie = await login();
	const response = await request("/api/logout", { method: "POST", cookie });
	assert.equal(response.status, 200);
	assert.match(sessionCookie(response), /session_token=;.*Max-Age=0/);
	assert.equal((await request("/api/session", { cookie })).status, 401);
});

test("dashboard KPIs require authentication and support stake and ward filtering", async () => {
	assert.equal((await request("/api/dashboard/kpis")).status, 401);
	const cookie = await login();
	const stakeResponse = await request("/api/dashboard/kpis", { cookie });
	assert.equal(stakeResponse.status, 200);
	const stakeBody = await stakeResponse.json();
	assert.equal(stakeBody.people.length, 53);
	assert.equal(stakeBody.people.filter((p) => p.convert).length, 14);
	assert.equal(stakeBody.people.filter((p) => p.pdeComplete).length, 17);
	assert.equal(stakeBody.people.filter((p) => p.pdePlanned).length, 4);
	assert.equal(stakeBody.people.filter((p) => p.pdeDeferred).length, 3);
	assert.equal(stakeBody.people.filter((p) => p.templeComplete).length, 3);
	assert.equal(stakeBody.people.filter((p) => p.templeEligible).length, 8);
	assert.equal(stakeBody.people.filter((p) => !p.templeEligible).length, 45);
	const stakeOrder = stakeBody.people.map((p) => ({ ward: p.ward, name: p.name }));
	assert.deepEqual(
		stakeOrder,
		[...stakeOrder].sort(
			(a, b) =>
				a.ward.localeCompare(b.ward, undefined, { numeric: true, sensitivity: "base" }) ||
				a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
		),
	);
	const melody = stakeBody.people.find((p) => p.name === "Carter, Melody");
	assert.equal(melody.ward, "1st");
	assert.equal(melody.convert, false);
	assert.equal(melody.baptismDate, "");
	assert.equal(typeof melody.pdeComplete, "boolean");
	assert.equal(typeof melody.templeComplete, "boolean");
	const samantha = stakeBody.people.find((p) => p.name === "Dimas, Samantha");
	assert.equal(samantha.baptismDate, "7/27/26");
	assert.deepEqual(
		{ ...stakeBody, people: undefined },
		{
			scope: "Stake",
			selectedWard: null,
			wards: ["1st", "2nd", "3rd", "4th", "5th", "6th", "9th"],
			units: [
				{ id: 1, name: "Stake" },
				...["1st", "2nd", "3rd", "4th", "5th", "6th", "9th"].map((name, i) => ({
					id: i + 2,
					name,
				})),
			],
			selectedUnit: 1,
			totalPeople: 53,
			pde: {
				complete: 17,
				total: 53,
				percent: 32.08,
				planned: 4,
				deferred: 3,
			},
			temple: {
				complete: 3,
				eligible: 8,
				percent: 37.5,
				planned: 1,
				notYetEligible: 45,
			},
			people: undefined,
		},
	);

	const wardResponse = await request("/api/dashboard/kpis?ward=2nd", { cookie });
	assert.equal(wardResponse.status, 200);
	const wardBody = await wardResponse.json();
	assert.equal(wardBody.people.length, 10);
	const wardNames = wardBody.people.map((p) => p.name);
	assert.deepEqual(
		wardNames,
		[...wardNames].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
	);
	assert.ok(wardBody.people.some((p) => p.name === "Dimas, Samantha"));
	assert.deepEqual(
		{ ...wardBody, people: undefined },
		{
			scope: "2nd",
			selectedWard: "2nd",
			wards: ["1st", "2nd", "3rd", "4th", "5th", "6th", "9th"],
			units: [
				{ id: 1, name: "Stake" },
				...["1st", "2nd", "3rd", "4th", "5th", "6th", "9th"].map((name, i) => ({
					id: i + 2,
					name,
				})),
			],
			selectedUnit: 3,
			totalPeople: 10,
			pde: {
				complete: 3,
				total: 10,
				percent: 30,
				planned: 0,
				deferred: 0,
			},
			temple: {
				complete: 2,
				eligible: 3,
				percent: 66.67,
				planned: 0,
				notYetEligible: 7,
			},
			people: undefined,
		},
	);

	const unknownWard = await request("/api/dashboard/kpis?ward=99th", { cookie });
	assert.equal(unknownWard.status, 400);
});

test("CSV parser handles quoted fields, CRLF lines, footer rows, and empty input", () => {
	const sample = [
		"Ward,Name,Age,M|F,Convert,Baptism,Priesthood,PDE,PDE Date,Temple,Temple Date,Notes",
		'1st,"Doe, Jane",14,F,TRUE,1/1/26,N/A,Yes,2/1/26,Yes,3/1/26,"Note with, comma and ""quotes"""',
		'2nd,"Smith, Sam",11,M,FALSE,,,Defer,,Not Yet Eligible,,',
		",,,,,,,50.00%,,100.00%,,",
	].join("\r\n");

	const records = parseTempleFocusCsv(sample);
	assert.equal(records.length, 2);
	assert.equal(records[0].name, "Doe, Jane");
	assert.equal(records[0].notes, 'Note with, comma and "quotes"');
	assert.throws(() => parseTempleFocusCsv("Ward,Name\n,Missing Ward"), /missing a ward/i);

	const kpis = computeStakeKpis(records);
	assert.equal(kpis.totalPeople, 2);
	assert.equal(kpis.pde.percent, 50);
	assert.equal(kpis.pde.deferred, 1);
	assert.equal(kpis.temple.percent, 100);
	assert.equal(kpis.temple.eligible, 1);
	assert.equal(kpis.temple.notYetEligible, 1);

	const emptyKpis = computeStakeKpis(parseTempleFocusCsv("Ward,Name\n"));
	assert.equal(emptyKpis.totalPeople, 0);
	assert.equal(emptyKpis.pde.percent, 0);
	assert.equal(emptyKpis.temple.percent, 0);
});

test("dashboard KPIs fetch and cache live CSV when GOOGLE_SHEET_CSV_URL is set", async () => {
	clearSheetCache();
	const originalFetch = globalThis.fetch;
	let fetchCount = 0;
	const sampleCsv = [
		"Ward,Name,Age,M|F,Convert,Baptism,Priesthood,PDE,PDE Date,Temple,Temple Date,Notes",
		'1st,"Live, Person",16,F,TRUE,6/1/26,N/A,Yes,6/15/26,Yes,7/1/26,',
	].join("\n");

	try {
		const cookie = await login();
		globalThis.fetch = async (url) => {
			fetchCount++;
			assert.equal(url, "https://docs.google.com/spreadsheets/d/test/export?format=csv&gid=0");
			return new Response(sampleCsv, {
				status: 200,
				headers: { "Content-Type": "text/csv; charset=utf-8" },
			});
		};
		const sheetEnv = {
			...env,
			GOOGLE_SHEET_CSV_URL: "https://docs.google.com/spreadsheets/d/test/export?format=csv&gid=0",
		};

		const first = await request("/api/dashboard/kpis", { cookie }, sheetEnv);
		assert.equal(first.status, 200);
		const firstBody = await first.json();
		assert.equal(firstBody.totalPeople, 1);
		assert.equal(firstBody.people[0].name, "Live, Person");
		assert.equal(fetchCount, 1);

		const cached = await request("/api/dashboard/kpis?ward=1st", { cookie }, sheetEnv);
		assert.equal(cached.status, 200);
		assert.equal(fetchCount, 1);

		const refreshed = await request("/api/dashboard/kpis?refresh=1", { cookie }, sheetEnv);
		assert.equal(refreshed.status, 200);
		assert.equal(fetchCount, 2);
	} finally {
		globalThis.fetch = originalFetch;
		clearSheetCache();
	}
});

test("dashboard KPIs return 502 if Google Sheets fails or returns HTML", async () => {
	clearSheetCache();
	const originalFetch = globalThis.fetch;
	const sheetEnv = {
		...env,
		GOOGLE_SHEET_CSV_URL: "https://docs.google.com/spreadsheets/d/private/export?format=csv&gid=0",
	};

	try {
		const cookie = await login();

		globalThis.fetch = async () =>
			new Response("<!DOCTYPE html><html>Sign in</html>", {
				status: 200,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		const htmlRes = await request("/api/dashboard/kpis", { cookie }, sheetEnv);
		assert.equal(htmlRes.status, 502);

		globalThis.fetch = async () => new Response("Not Found", { status: 404 });
		const errRes = await request("/api/dashboard/kpis", { cookie }, sheetEnv);
		assert.equal(errRes.status, 502);
	} finally {
		globalThis.fetch = originalFetch;
		clearSheetCache();
	}
});
