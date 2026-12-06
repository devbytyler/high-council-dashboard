import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import app, { clearSheetCache } from "./index.ts";
import { computeStakeKpis, parseTempleFocusCsv } from "./dashboard.ts";

const env = {
	ALLOWED_EMAILS: " member@example.com , second@example.com ",
	SESSION_SECRET: "test-only-secret-that-is-at-least-32-characters",
	TURNSTILE_SECRET: "test-only-turnstile-secret",
	TURNSTILE_HOSTNAMES: " dashboard.example ",
};
const origin = "https://dashboard.example";
const siteverifyUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const tokenField = "cf-turnstile-response";
const token = "test-turnstile-token";
const approvedChallenge = { success: true, action: "login", hostname: "dashboard.example" };

beforeEach(({ mock }) => {
	mock.method(globalThis, "fetch", async (url) => {
		assert.equal(url, siteverifyUrl);
		return Response.json(approvedChallenge);
	});
});

function request(
	path,
	{ method = "GET", cookie, body, requestOrigin = origin } = {},
	bindings = env,
) {
	return app.request(
		`${origin}${path}`,
		{
			method,
			headers: {
				Origin: requestOrigin,
				...(cookie ? { Cookie: cookie } : {}),
				...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			},
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		},
		bindings,
	);
}

async function login() {
	const response = await request("/api/login", {
		method: "POST",
		body: { email: " MEMBER@Example.com ", [tokenField]: token },
	});
	assert.equal(response.status, 200);
	return response.headers.get("set-cookie").split(";")[0];
}

test("approved email receives a secure session usable by protected APIs", async () => {
	const response = await request("/api/login", {
		method: "POST",
		body: { email: " MEMBER@Example.com ", [tokenField]: token },
	});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { email: "member@example.com" });
	const setCookie = response.headers.get("set-cookie");
	for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Max-Age=86400"]) {
		assert.ok(setCookie.includes(attribute));
	}
	const cookie = setCookie.split(";")[0];
	const session = await request("/api/session", { cookie });
	assert.deepEqual(await session.json(), { email: "member@example.com" });
	assert.equal(session.headers.get("cache-control"), "no-store");
	assert.equal((await request("/api/", { cookie })).status, 200);
});

test("unapproved and malformed emails are rejected without issuing cookies", async () => {
	for (const [email, status] of [
		["stranger@example.com", 403],
		["member@example.com.evil", 403],
		["invalid", 400],
		["", 400],
		[null, 400],
	]) {
		const response = await request("/api/login", {
			method: "POST",
			body: { email, [tokenField]: token },
		});
		assert.equal(response.status, status);
		assert.equal(response.headers.get("set-cookie"), null);
	}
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
				cookie: cookie.replace("dashboard_session=", "dashboard_session=x"),
			})
		).status,
		401,
	);
	assert.equal(
		(
			await request(
				"/api/session",
				{ cookie },
				{
					...env,
					ALLOWED_EMAILS: "second@example.com",
				},
			)
		).status,
		401,
	);
	assert.equal(
		(
			await request(
				"/api/",
				{ cookie },
				{
					...env,
					SESSION_SECRET: `${env.SESSION_SECRET}-rotated`,
				},
			)
		).status,
		401,
	);
});

test("expired and malformed signed sessions are rejected server-side", async () => {
	for (const value of [
		JSON.stringify({ email: "member@example.com", expiresAt: Date.now() - 1000 }),
		JSON.stringify({ email: "member@example.com" }),
		"invalid-json",
	]) {
		const signer = new Hono();
		signer.get("/", async (c) => {
			await setSignedCookie(c, "dashboard_session", value, env.SESSION_SECRET);
			return c.text("");
		});
		const signed = await signer.request(origin);
		const cookie = signed.headers.get("set-cookie").split(";")[0];
		assert.equal((await request("/api/session", { cookie })).status, 401);
	}
});

test("configuration fails closed and cross-origin state changes are denied", async () => {
	for (const bindings of [
		{},
		{ ...env, SESSION_SECRET: "short" },
		{ ...env, ALLOWED_EMAILS: "" },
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

test("logout clears the browser session cookie", async () => {
	const cookie = await login();
	const response = await request("/api/logout", { method: "POST", cookie });
	assert.equal(response.status, 200);
	assert.match(response.headers.get("set-cookie"), /dashboard_session=;.*Max-Age=0/);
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
			scope: "2nd Ward",
			selectedWard: "2nd",
			wards: ["1st", "2nd", "3rd", "4th", "5th", "6th", "9th"],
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
