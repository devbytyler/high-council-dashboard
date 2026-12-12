import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { act, createElement } from "react";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const email = "member@example.com";
const dom = new JSDOM("<div id='root'></div>", { url: "https://dashboard.example" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let server;
let App;
let formatConvertTooltip;
let root;
let createRoot;
let requests;
let loginStatus;
let sessionStatus;
let kpiStatus;
let widgetOptions;
let resetWidgets;
let aggregateOnly;
let assignedUnits;

const sampleKpis = {
	scope: "Stake",
	selectedWard: null,
	wards: ["1st", "2nd"],
	units: [
		{ id: 1, name: "Stake" },
		{ id: 2, name: "1st" },
		{ id: 3, name: "2nd" },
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
	assignments: [
		{ calling: "Consultant", email: "leader@example.com" },
		{ calling: "President", email: "leader@example.com" },
		{ calling: "Consultant", email: "second@example.com" },
	],
	people: [
		{
			id: "1st-0",
			name: "Carter, Melody",
			ward: "1st Ward",
			convert: false,
			baptismDate: "",
			pdeComplete: false,
			pdePlanned: false,
			pdeDeferred: true,
			templeComplete: false,
			templeEligible: false,
		},
		{
			id: "2nd-1",
			name: "Dimas, Samantha",
			ward: "2nd",
			convert: true,
			baptismDate: "7/27/26",
			pdeComplete: true,
			pdePlanned: false,
			pdeDeferred: false,
			templeComplete: true,
			templeEligible: true,
		},
		{
			id: "2nd-2",
			name: "Planned, Person",
			ward: "2nd",
			convert: false,
			baptismDate: "",
			pdeComplete: false,
			pdePlanned: true,
			pdeDeferred: false,
			templeComplete: false,
			templeEligible: true,
		},
	],
};

const wardKpisByWard = {
	"1st": {
		scope: "1st Ward",
		selectedWard: "1st",
		wards: ["1st", "2nd"],
		units: [
			{ id: 1, name: "Stake" },
			{ id: 2, name: "1st" },
			{ id: 3, name: "2nd" },
		],
		selectedUnit: 2,
		totalPeople: 5,
		pde: { complete: 1, total: 5, percent: 20, planned: 0, deferred: 0 },
		temple: { complete: 0, eligible: 0, percent: 0, planned: 0, notYetEligible: 5 },
		assignments: [{ calling: "Consultant", email: "ward@example.com" }],
		people: [
			{
				id: "1st-0",
				name: "Carter, Melody",
				ward: "1st",
				convert: false,
				baptismDate: "",
				pdeComplete: false,
				pdePlanned: false,
				pdeDeferred: true,
				templeComplete: false,
				templeEligible: false,
			},
		],
	},
	"2nd": {
		scope: "2nd Ward",
		selectedWard: "2nd",
		wards: ["1st", "2nd"],
		units: [
			{ id: 1, name: "Stake" },
			{ id: 2, name: "1st" },
			{ id: 3, name: "2nd" },
		],
		selectedUnit: 3,
		totalPeople: 10,
		pde: { complete: 3, total: 10, percent: 30, planned: 0, deferred: 0 },
		temple: { complete: 2, eligible: 3, percent: 66.67, planned: 0, notYetEligible: 7 },
		assignments: [],
		people: [
			{
				id: "2nd-0",
				name: "Dimas, Samantha",
				ward: "2nd",
				convert: true,
				baptismDate: "7/27/26",
				pdeComplete: true,
				pdePlanned: false,
				pdeDeferred: false,
				templeComplete: true,
				templeEligible: true,
			},
		],
	},
};

before(async () => {
	({ createRoot } = await import("react-dom/client"));
	server = await createServer({
		configFile: false,
		plugins: [react()],
		server: { middlewareMode: true, watch: null },
	});
	({ default: App, formatConvertTooltip } = await server.ssrLoadModule("/src/client/App.tsx"));
});

beforeEach(() => {
	window.history.replaceState(null, "", "/");
	requests = [];
	loginStatus = 200;
	sessionStatus = 401;
	kpiStatus = 200;
	widgetOptions = undefined;
	resetWidgets = [];
	aggregateOnly = false;
	assignedUnits = [{ id: 1, name: "Stake" }];
	window.turnstile = {
		render(_container, options) {
			widgetOptions = options;
			return "login-widget";
		},
		reset(id) {
			resetWidgets.push(id);
		},
		remove() {},
	};
	globalThis.fetch = async (path, options) => {
		requests.push({ path, options });
		if (path.startsWith("/api/dashboard/kpis")) {
			const url = new URL(path, "https://dashboard.example");
			const unit = url.searchParams.get("unit");
			let payload =
				unit === "2" ? wardKpisByWard["1st"] : unit === "3" ? wardKpisByWard["2nd"] : sampleKpis;
			if (aggregateOnly && unit === "1") {
				const { people: _people, assignments: _assignments, ...summary } = sampleKpis;
				payload = { ...summary, wards: ["1st"], units: sampleKpis.units.slice(0, 2) };
			}
			return Response.json(kpiStatus === 200 ? payload : { error: "Unable to load metrics." }, {
				status: kpiStatus,
			});
		}
		const status = path === "/api/session" ? sessionStatus : loginStatus;
		const payload =
			status === 200
				? path === "/api/session"
					? { email, assignedUnits }
					: { success: true }
				: { error: "Access denied." };
		return Response.json(payload, { status });
	};
	root = createRoot(document.getElementById("root"));
});

afterEach(async () => {
	await act(async () => root.unmount());
});

after(async () => {
	await server?.close();
	dom.window.close();
});

async function render() {
	await act(async () => root.render(createElement(App)));
}

async function submit(token = "test-turnstile-token") {
	if (token) await act(async () => widgetOptions.callback(token));
	await act(async () => {
		document
			.querySelector("form")
			.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
	});
}

async function enterEmail(value) {
	const input = document.querySelector("input");
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(
			input,
			value,
		);
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

test("requesting a sign-in link prompts the user to check their inbox, without showing the dashboard", async () => {
	await render();
	await enterEmail(email);
	await submit();
	assert.equal(document.querySelector(".user-menu-trigger"), null);
	assert.match(
		document.querySelector("[role='status']").textContent,
		/a sign-in link is on its way/,
	);
	assert.equal(
		document.querySelector("button[type='submit']").textContent,
		"Send another sign-in link",
	);
	assert.deepEqual(JSON.parse(requests.find(({ path }) => path === "/api/login").options.body), {
		email,
		"cf-turnstile-response": "test-turnstile-token",
	});
	assert.equal(
		requests.some(({ path }) => path.startsWith("/api/dashboard/")),
		false,
	);
	await enterEmail("second@example.com");
	assert.equal(document.querySelector("button[type='submit']").textContent, "Send sign-in link");
});

test("login waits for a current challenge and resets it after a rejected attempt", async () => {
	loginStatus = 403;
	await render();
	await enterEmail(email);
	const button = document.querySelector("button[type='submit']");
	const logins = () => requests.filter(({ path }) => path === "/api/login");
	assert.equal(button.disabled, true);
	await submit(null);
	assert.equal(logins().length, 0);

	await act(async () => widgetOptions.callback("expired-token"));
	assert.equal(button.disabled, false);
	await act(async () => widgetOptions["expired-callback"]());
	assert.equal(button.disabled, true);
	await submit(null);
	assert.equal(logins().length, 0);

	await submit("first-token");
	assert.deepEqual(resetWidgets, ["login-widget"]);
	assert.equal(document.querySelector("[role='alert']").textContent, "Access denied.");
	assert.equal(button.disabled, true);
	await submit("retry-token");
	assert.deepEqual(
		logins().map(({ options }) => JSON.parse(options.body)["cf-turnstile-response"]),
		["first-token", "retry-token"],
	);
});

test("an invalid link returns to sign-in with a retry message", async () => {
	window.history.replaceState(null, "", "/?login=link&error=INVALID_TOKEN");
	await render();
	assert.match(document.querySelector("[role='alert']").textContent, /link is no longer valid/);
	assert.equal(document.querySelector(".user-menu-trigger"), null);
	assert.ok(document.querySelector("input"));
});

test("a returning browser opens the dashboard directly and can sign out", async () => {
	sessionStatus = 200;
	await render();
	assert.ok(document.querySelector(".user-menu-trigger"));
	assert.equal(
		requests.some(({ path }) => path === "/api/login"),
		false,
	);
	await act(async () => document.querySelector(".user-menu-trigger").click());
	assert.equal(document.querySelector("[role='menuitem']").textContent, "Sign out");
	await act(async () => document.querySelector("[role='menuitem']").click());
	assert.ok(
		requests.some(({ path, options }) => path === "/api/logout" && options.method === "POST"),
	);
	assert.equal(document.querySelector(".user-menu-trigger"), null);
	assert.ok(document.querySelector("input"));
});

test("an API session rejection returns the user to sign-in", async () => {
	sessionStatus = 200;
	kpiStatus = 401;
	await render();
	assert.equal(document.querySelector(".user-menu-trigger"), null);
	assert.ok(document.querySelector("input"));
});

test("the directory toggle collapses and restores the panel", async () => {
	sessionStatus = 200;
	await render();
	const panel = document.querySelector("#directory-panel");
	const toggle = document.querySelector(".directory-toggle");
	assert.equal(panel.getAttribute("aria-label"), "Unit Info");
	assert.equal(panel.querySelector("h2").textContent, "Unit Info");
	assert.equal(panel.querySelectorAll(".directory-item").length, 2);
	assert.deepEqual(
		[...panel.querySelectorAll(".directory-item")].map((item) => ({
			calling: item.querySelector("strong").textContent,
			emails: [...item.querySelectorAll(".directory-emails li")].map((email) => email.textContent),
		})),
		[
			{ calling: "Consultant", emails: ["leader@example.com", "second@example.com"] },
			{ calling: "President", emails: ["leader@example.com"] },
		],
	);
	assert.match(panel.textContent, /President/);
	assert.match(panel.textContent, /leader@example.com/);
	assert.equal(panel.querySelector("input"), null);
	assert.equal(toggle.getAttribute("aria-label"), "Hide Unit Info");
	assert.equal(toggle.getAttribute("aria-expanded"), "true");
	assert.equal(panel.classList.contains("is-collapsed"), false);
	assert.ok(document.querySelector(".dashboard-content.has-directory"));
	assert.ok(
		document.querySelector(".people-section").compareDocumentPosition(panel) &
			window.Node.DOCUMENT_POSITION_FOLLOWING,
	);
	await act(async () => toggle.click());
	assert.equal(toggle.getAttribute("aria-label"), "Show Unit Info");
	assert.equal(toggle.getAttribute("aria-expanded"), "false");
	assert.equal(panel.classList.contains("is-collapsed"), true);
	assert.equal(document.querySelector(".dashboard-content.has-directory"), null);
	await act(async () => toggle.click());
	assert.equal(panel.classList.contains("is-collapsed"), false);
	assert.ok(document.querySelector(".dashboard-content.has-directory"));
});

test("signed-in dashboard fetches and renders stake-wide KPIs", async () => {
	sessionStatus = 200;
	await render();
	assert.equal(requests.filter(({ path }) => path === "/api/dashboard/kpis?unit=1").length, 1);
	assert.ok(document.querySelector("section[aria-label='Stake KPIs']"));
	assert.ok(document.querySelector(".user-menu svg.user-avatar"));
	assert.equal(document.querySelector(".user-menu-trigger").textContent, "");
	assert.equal(document.querySelector(".header-action-btn"), null);
	assert.equal(document.querySelector("[role='menu']"), null);
	await act(async () => document.querySelector(".user-menu-trigger").click());
	assert.ok(document.querySelector("[role='menu']"));
	assert.match(document.querySelector(".user-greeting").textContent, /Hello, member/);
	await act(async () => {
		document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	});
	assert.equal(document.querySelector("[role='menu']"), null);
	const cards = [...document.querySelectorAll(".kpi-card")].map((card) => card.textContent);
	assert.equal(cards.length, 3);
	assert.match(cards[0], /Total People53/);
	assert.match(cards[1], /PDE Complete %32\.1%/);
	assert.match(cards[1], /17 of 53 complete/);
	assert.match(cards[2], /Temple Complete %37\.5%/);
	assert.match(cards[2], /3 of 8 eligible/);
	assert.deepEqual(
		[...document.querySelectorAll(".people-name")].map((item) => item.textContent),
		["Carter, Melody", "Dimas, Samantha", "Planned, Person"],
	);
	assert.deepEqual(
		[...document.querySelectorAll(".people-ward")].map((item) => item.textContent),
		["1st Ward", "2nd Ward"],
	);
	assert.deepEqual(
		[...document.querySelectorAll(".people-group")].map((group) => [
			group.getAttribute("aria-label"),
			[...group.querySelectorAll(".people-name")].map((item) => item.textContent),
		]),
		[
			["1st Ward", ["Carter, Melody"]],
			["2nd Ward", ["Dimas, Samantha", "Planned, Person"]],
		],
	);
	const convertIndicators = document.querySelectorAll(".convert-indicator");
	assert.equal(convertIndicators.length, 1);
	const expectedConvertLabel = formatConvertTooltip("7/27/26");
	assert.equal(convertIndicators[0].getAttribute("aria-label"), expectedConvertLabel);
	assert.equal(convertIndicators[0].getAttribute("aria-expanded"), "false");
	assert.equal(document.querySelector(".convert-tooltip").textContent, expectedConvertLabel);
	await act(async () => convertIndicators[0].click());
	assert.equal(convertIndicators[0].getAttribute("aria-expanded"), "true");
	assert.ok(document.querySelector(".convert-indicator-wrap.is-open"));
	await act(async () => {
		document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	});
	assert.equal(convertIndicators[0].getAttribute("aria-expanded"), "false");
	const statusPills = [...document.querySelectorAll(".status-pill")].map((pill) => ({
		text: pill.textContent,
		label: pill.getAttribute("aria-label"),
		complete: pill.classList.contains("is-complete"),
		planned: pill.classList.contains("is-planned"),
		deferred: pill.classList.contains("is-deferred"),
		waiting: pill.classList.contains("is-waiting"),
		hasIcon: pill.querySelector("svg") !== null,
	}));
	assert.deepEqual(statusPills, [
		{
			text: "PDE",
			label: "PDE deferred",
			complete: false,
			planned: false,
			deferred: true,
			waiting: false,
			hasIcon: true,
		},
		{
			text: "Temple",
			label: "Temple not yet eligible",
			complete: false,
			planned: false,
			deferred: false,
			waiting: true,
			hasIcon: true,
		},
		{
			text: "PDE",
			label: "PDE complete",
			complete: true,
			planned: false,
			deferred: false,
			waiting: false,
			hasIcon: true,
		},
		{
			text: "Temple",
			label: "Temple complete",
			complete: true,
			planned: false,
			deferred: false,
			waiting: false,
			hasIcon: true,
		},
		{
			text: "PDE",
			label: "PDE planned",
			complete: false,
			planned: true,
			deferred: false,
			waiting: false,
			hasIcon: true,
		},
		{
			text: "Temple",
			label: "Temple incomplete",
			complete: false,
			planned: false,
			deferred: false,
			waiting: false,
			hasIcon: false,
		},
	]);

	const filterButtons = [...document.querySelectorAll(".filter-pill")];
	assert.deepEqual(
		filterButtons.map((btn) => btn.textContent),
		["Recent Convert", "Temple Eligible"],
	);
	const [recentConvertBtn, templeEligibleBtn] = filterButtons;
	assert.equal(recentConvertBtn.getAttribute("aria-pressed"), "false");
	assert.equal(templeEligibleBtn.getAttribute("aria-pressed"), "false");
	await act(async () => recentConvertBtn.click());
	assert.equal(recentConvertBtn.getAttribute("aria-pressed"), "true");
	assert.deepEqual(
		[...document.querySelectorAll(".people-name")].map((item) => item.textContent),
		["Dimas, Samantha"],
	);
	assert.equal(document.querySelector(".people-count").textContent, "1");
	assert.deepEqual(
		[...document.querySelectorAll(".people-ward")].map((item) => item.textContent),
		["2nd Ward"],
	);
	await act(async () => recentConvertBtn.click());
	assert.equal(document.querySelectorAll(".people-item").length, 3);

	await act(async () => templeEligibleBtn.click());
	assert.equal(templeEligibleBtn.getAttribute("aria-pressed"), "true");
	assert.deepEqual(
		[...document.querySelectorAll(".people-name")].map((item) => item.textContent),
		["Dimas, Samantha", "Planned, Person"],
	);
	assert.equal(document.querySelector(".people-count").textContent, "2");
	await act(async () => recentConvertBtn.click());
	assert.deepEqual(
		[...document.querySelectorAll(".people-name")].map((item) => item.textContent),
		["Dimas, Samantha"],
	);
	await act(async () => {
		recentConvertBtn.click();
		templeEligibleBtn.click();
	});
	assert.equal(document.querySelectorAll(".people-item").length, 3);

	const select = document.querySelector("#ward-filter");
	const options = [...select.querySelectorAll("option")].map((o) => o.textContent);
	assert.deepEqual(options, ["Stake", "1st", "2nd"]);

	await act(async () => {
		select.value = "3";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.ok(requests.some(({ path }) => path === "/api/dashboard/kpis?unit=3"));
	assert.ok(document.querySelector("section[aria-label='2nd Ward KPIs']"));
	assert.match(
		document.querySelector("#directory-panel").textContent,
		/No assignments for this unit/,
	);
	const secondWardCards = [...document.querySelectorAll(".kpi-card")].map((c) => c.textContent);
	assert.match(secondWardCards[0], /Total People10/);
	assert.match(secondWardCards[2], /Temple Complete %66\.7%/);
	assert.deepEqual(
		[...document.querySelectorAll(".people-name")].map((item) => item.textContent),
		["Dimas, Samantha"],
	);

	await act(async () => {
		select.value = "2";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	const firstWardCards = [...document.querySelectorAll(".kpi-card")].map((c) => c.textContent);
	assert.match(firstWardCards[2], /Temple Complete %N\/A/);
	assert.match(document.querySelector("#directory-panel").textContent, /ward@example.com/);
	assert.doesNotMatch(document.querySelector("#directory-panel").textContent, /leader@example.com/);
});

test("a single assigned ward opens automatically", async () => {
	sessionStatus = 200;
	assignedUnits = [{ id: 2, name: "1st" }];
	await render();
	assert.ok(requests.some(({ path }) => path === "/api/dashboard/kpis?unit=2"));
	assert.equal(document.querySelector("#ward-filter").value, "2");
	assert.ok(document.querySelector("section[aria-label='1st Ward KPIs']"));
});

test("multiple assigned units require a choice before loading metrics", async () => {
	sessionStatus = 200;
	assignedUnits = [
		{ id: 2, name: "1st" },
		{ id: 3, name: "2nd" },
	];
	await render();
	const select = document.querySelector("#ward-filter");
	assert.deepEqual(
		[...select.options].map((option) => option.textContent),
		["Choose a unit", "1st", "2nd"],
	);
	assert.match(document.body.textContent, /Choose an assigned unit/);
	assert.equal(
		requests.some(({ path }) => path.startsWith("/api/dashboard/")),
		false,
	);
	assert.equal(document.querySelector(".kpi-card"), null);
	await act(async () => {
		select.value = "3";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.ok(requests.some(({ path }) => path === "/api/dashboard/kpis?unit=3"));
	assert.ok(document.querySelector("section[aria-label='2nd Ward KPIs']"));
	assert.deepEqual(
		[...select.options].map((option) => option.textContent),
		["Stake", "1st", "2nd"],
	);
});

test("switching units hides the previous scope until the new metrics arrive", async () => {
	sessionStatus = 200;
	await render();
	const fetchMetrics = globalThis.fetch;
	let resolveMetrics;
	globalThis.fetch = (path, options) => {
		if (path === "/api/dashboard/kpis?unit=2") {
			return new Promise((resolve) => {
				resolveMetrics = () => resolve(Response.json(wardKpisByWard["1st"]));
			});
		}
		return fetchMetrics(path, options);
	};
	await act(async () => {
		const select = document.querySelector("#ward-filter");
		select.value = "2";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.match(document.body.textContent, /Loading metrics/);
	assert.equal(document.querySelector(".kpi-card"), null);
	assert.equal(document.querySelector(".people-section"), null);
	assert.equal(document.querySelector(".directory-panel"), null);
	assert.equal(document.querySelector(".directory-toggle"), null);
	await act(async () => resolveMetrics());
	assert.ok(document.querySelector("section[aria-label='1st Ward KPIs']"));
	assert.match(document.querySelector("#directory-panel").textContent, /ward@example.com/);
});

test("a user with multiple assignments can choose another unit after a loading error", async () => {
	sessionStatus = 200;
	kpiStatus = 500;
	assignedUnits = [
		{ id: 2, name: "1st" },
		{ id: 3, name: "2nd" },
	];
	await render();
	const select = document.querySelector("#ward-filter");
	await act(async () => {
		select.value = "2";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.equal(document.querySelector("[role='alert']").textContent, "Unable to load metrics.");
	assert.equal(select.disabled, false);
	kpiStatus = 200;
	await act(async () => {
		select.value = "3";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.ok(document.querySelector("section[aria-label='2nd Ward KPIs']"));
});

test("ancestor-only views show totals without a people list or inaccessible units", async () => {
	sessionStatus = 200;
	aggregateOnly = true;
	await render();
	assert.equal(
		document.querySelector(".access-message").textContent,
		"You do not have access to the full details of Stake.",
	);
	assert.equal(document.querySelector(".people-section"), null);
	assert.equal(document.querySelector(".directory-panel"), null);
	assert.deepEqual(
		[...document.querySelectorAll("#ward-filter option")].map((option) => option.textContent),
		["Stake", "1st"],
	);
	await act(async () => {
		const select = document.querySelector("#ward-filter");
		select.value = "2";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.equal(document.querySelectorAll(".people-item").length, 1);
	assert.equal(document.querySelector(".access-message"), null);
});

test("KPI fetch failure displays an error alert", async () => {
	sessionStatus = 200;
	kpiStatus = 500;
	await render();
	assert.equal(document.querySelector("[role='alert']").textContent, "Unable to load metrics.");
	assert.equal(document.querySelectorAll(".kpi-card").length, 0);
	const select = document.querySelector("#ward-filter");
	assert.equal(select.textContent, "Units unavailable");
	assert.equal(select.disabled, true);
});

test("formatConvertTooltip formats baptism dates as time-ago and falls back cleanly", () => {
	const now = new Date(2026, 11, 2); // Dec 2, 2026
	assert.equal(formatConvertTooltip("", now), "Recent convert");
	assert.equal(formatConvertTooltip("invalid", now), "Recent convert");
	assert.equal(formatConvertTooltip("12/2/26", now), "Recent convert, today");
	assert.equal(formatConvertTooltip("12/1/26", now), "Recent convert, 1 day ago");
	assert.equal(formatConvertTooltip("11/25/26", now), "Recent convert, 7 days ago");
	assert.equal(formatConvertTooltip("11/17/26", now), "Recent convert, 2 weeks ago");
	assert.equal(formatConvertTooltip("10/24/26", now), "Recent convert, 1 month ago");
	assert.equal(formatConvertTooltip("5/31/26", now), "Recent convert, 6 months ago");
	assert.equal(formatConvertTooltip("10/10/2025", now), "Recent convert, 1 year ago");
	assert.equal(formatConvertTooltip("12/10/26", now), "Recent convert");
});
