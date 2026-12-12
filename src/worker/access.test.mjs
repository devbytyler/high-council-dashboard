import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { loadAccess } from "./access.ts";
import {
	app,
	applyMigration,
	env,
	latestLink,
	login,
	mails,
	origin,
	request,
	requestLink,
	sessionCookie,
	sessionDuration,
} from "./test-support.mjs";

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

test("the directory exposes only assignments directly in a fully readable selected unit", async () => {
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare("INSERT INTO calling (id, title) VALUES (2, 'Consultant')"),
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (2, 2, 'ward@example.com'), (2, 3, 'sibling@example.com')",
		),
	]);
	assert.equal((await request("/api/dashboard/kpis?unit=2")).status, 401);
	const cookie = await login();
	const stake = await (await request("/api/dashboard/kpis?unit=1", { cookie })).json();
	assert.deepEqual(stake.assignments, [
		{ calling: "President", email: "member@example.com" },
		{ calling: "President", email: "second@example.com" },
	]);
	const ward = await (await request("/api/dashboard/kpis?unit=2", { cookie })).json();
	assert.deepEqual(ward.assignments, [{ calling: "Consultant", email: "ward@example.com" }]);
	const empty = await (await request("/api/dashboard/kpis?unit=4", { cookie })).json();
	assert.deepEqual(empty.assignments, []);

	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare(
			"DELETE FROM assignment WHERE unit_id = 1 AND email = 'member@example.com'",
		),
		env.AUTH_DB.prepare(
			"INSERT INTO assignment (calling_id, unit_id, email) VALUES (2, 2, 'member@example.com')",
		),
	]);
	const ancestor = await (await request("/api/dashboard/kpis?unit=1", { cookie })).json();
	assert.equal("assignments" in ancestor, false);
	assert.equal("people" in ancestor, false);
	const scoped = await (await request("/api/dashboard/kpis?unit=2", { cookie })).json();
	assert.deepEqual(scoped.assignments, [
		{ calling: "Consultant", email: "member@example.com" },
		{ calling: "Consultant", email: "ward@example.com" },
	]);
	assert.equal((await request("/api/dashboard/kpis?unit=3", { cookie })).status, 400);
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
