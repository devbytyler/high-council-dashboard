import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach } from "node:test";
import { getPlatformProxy } from "wrangler";
import app from "./index.ts";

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

export {
	app,
	applyMigration,
	approvedChallenge,
	env,
	latestLink,
	login,
	mails,
	origin,
	request,
	requestLink,
	sessionCookie,
	sessionDuration,
	siteverifyUrl,
	token,
	tokenField,
};
