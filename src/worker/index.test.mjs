import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import { clearSheetCache } from "./index.ts";
import { computeStakeKpis, parseTempleFocusCsv } from "./dashboard.ts";
import {
	app,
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
} from "./test-support.mjs";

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

test("local sign-in follows the actual port without accepting other origins", async () => {
	const localOrigin = "http://localhost:5174";
	const localEnv = {
		...env,
		BETTER_AUTH_URL: "http://localhost:5173",
		TURNSTILE_HOSTNAMES: "localhost",
	};
	globalThis.fetch.mock.mockImplementation(async (url, options) => {
		if (url === siteverifyUrl) {
			return Response.json({ ...approvedChallenge, hostname: "localhost" });
		}
		mails.push(JSON.parse(options.body));
		return Response.json({ id: "fake-email" });
	});

	assert.equal((await app.request(`${localOrigin}/api/session`, {}, localEnv)).status, 401);
	const loginResponse = await app.request(
		`${localOrigin}/api/login`,
		{
			method: "POST",
			headers: { Origin: localOrigin, "Content-Type": "application/json" },
			body: JSON.stringify({ email: "member@example.com", [tokenField]: token }),
		},
		localEnv,
	);
	assert.equal(loginResponse.status, 200);
	const link = new URL(mails[0].text.match(/http:\/\/\S+/)[0]);
	assert.equal(link.origin, localOrigin);
	const redeemed = await app.request(link, {}, localEnv);
	assert.equal(redeemed.status, 302);
	assert.equal(redeemed.headers.get("location"), `${localOrigin}/`);
	const cookie = redeemed.headers.getSetCookie().find((value) => value.includes("session_token="));
	assert.ok(cookie);
	assert.equal(
		(await app.request(`${localOrigin}/api/session`, { headers: { Cookie: cookie } }, localEnv))
			.status,
		200,
	);

	for (const url of ["http://127.0.0.1:5174", "https://localhost:5174", "http://evil.example"]) {
		assert.equal((await app.request(`${url}/api/session`, {}, localEnv)).status, 403);
	}
	assert.equal(
		(
			await app.request(
				`${localOrigin}/api/logout`,
				{ method: "POST", headers: { Origin: "http://localhost:5173" } },
				localEnv,
			)
		).status,
		403,
	);
	assert.equal((await app.request(`${localOrigin}/api/session`, {}, env)).status, 403);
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
			assignments: [
				{ calling: "President", email: "member@example.com" },
				{ calling: "President", email: "second@example.com" },
			],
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
			assignments: [],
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
