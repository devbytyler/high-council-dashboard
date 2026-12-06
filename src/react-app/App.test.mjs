import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { act, createElement } from "react";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const storageKey = "dashboard.rememberedEmail";
const email = "member@example.com";
const dom = new JSDOM("<div id='root'></div>", { url: "https://dashboard.example" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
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

const sampleKpis = {
	scope: "Stake",
	selectedWard: null,
	wards: ["1st", "2nd"],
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
		totalPeople: 5,
		pde: { complete: 1, total: 5, percent: 20, planned: 0, deferred: 0 },
		temple: { complete: 0, eligible: 0, percent: 0, planned: 0, notYetEligible: 5 },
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
		totalPeople: 10,
		pde: { complete: 3, total: 10, percent: 30, planned: 0, deferred: 0 },
		temple: { complete: 2, eligible: 3, percent: 66.67, planned: 0, notYetEligible: 7 },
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
	({ default: App, formatConvertTooltip } = await server.ssrLoadModule("/src/react-app/App.tsx"));
});

beforeEach(() => {
	globalThis.localStorage = dom.window.localStorage;
	localStorage.clear();
	requests = [];
	loginStatus = 200;
	sessionStatus = 401;
	kpiStatus = 200;
	widgetOptions = undefined;
	resetWidgets = [];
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
			const ward = url.searchParams.get("ward");
			const payload = ward ? wardKpisByWard[ward] : sampleKpis;
			return Response.json(kpiStatus === 200 ? payload : { error: "Unable to load metrics." }, {
				status: kpiStatus,
			});
		}
		const status = path === "/api/session" ? sessionStatus : loginStatus;
		return Response.json(status === 200 ? { email } : { error: "Access denied." }, { status });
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

test("successful email entry is remembered across visits and checked again", async () => {
	await render();
	const input = document.querySelector("input");
	await act(async () => {
		Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(
			input,
			email,
		);
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
	await submit();
	assert.ok(document.querySelector(".user-menu-trigger"));
	assert.equal(localStorage.getItem(storageKey), email);
	assert.equal(document.querySelector("[role='menuitem']"), null);
	await act(async () => document.querySelector(".user-menu-trigger").click());
	assert.match(document.querySelector(".user-greeting").textContent, /Hello, member/);
	assert.equal(document.querySelector("[role='menuitem']").textContent, "Sign out");
	await act(async () => document.querySelector("[role='menuitem']").click());
	assert.equal(document.querySelector("button").textContent, `Continue as ${email}`);
	assert.equal(localStorage.getItem(storageKey), email);
	await act(async () => root.unmount());
	root = createRoot(document.getElementById("root"));
	await render();
	assert.equal(document.querySelector("button").textContent, `Continue as ${email}`);
	await submit();
	const logins = requests.filter(({ path }) => path === "/api/login");
	assert.equal(logins.length, 2);
	assert.deepEqual(JSON.parse(logins[1].options.body), {
		email,
		"cf-turnstile-response": "test-turnstile-token",
	});
});

test("login waits for a current challenge and resets it after a rejected attempt", async () => {
	localStorage.setItem(storageKey, email);
	loginStatus = 403;
	await render();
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
	assert.equal(button.disabled, true);
	await submit("retry-token");
	assert.deepEqual(
		logins().map(({ options }) => JSON.parse(options.body)["cf-turnstile-response"]),
		["first-token", "retry-token"],
	);
});

test("a remembered email never grants access when the server rejects it", async () => {
	localStorage.setItem(storageKey, email);
	loginStatus = 403;
	await render();
	assert.equal(document.querySelector("input"), null);
	await submit();
	assert.equal(document.querySelector("[role='alert']").textContent, "Access denied.");
	assert.equal(document.querySelector(".user-menu-trigger"), null);
	await act(async () => {
		document.querySelector("button.secondary").click();
	});
	assert.equal(localStorage.getItem(storageKey), null);
	assert.ok(document.querySelector("input"));
	assert.equal(document.querySelector("[role='alert']"), null);
});

test("an existing session offers Continue rather than skipping the returning-user screen", async () => {
	sessionStatus = 200;
	await render();
	assert.equal(document.querySelector("button").textContent, `Continue as ${email}`);
	assert.equal(localStorage.getItem(storageKey), email);
	assert.equal(document.querySelector(".user-menu-trigger"), null);
	await submit();
	assert.ok(document.querySelector(".user-menu-trigger"));
});

test("unavailable browser storage does not prevent admission", async () => {
	sessionStatus = 200;
	globalThis.localStorage = {
		getItem() {
			throw new Error("Storage blocked");
		},
		setItem() {
			throw new Error("Storage blocked");
		},
	};
	await render();
	await submit();
	assert.ok(document.querySelector(".user-menu-trigger"));
});

test("signed-in dashboard fetches and renders stake-wide KPIs", async () => {
	sessionStatus = 200;
	await render();
	assert.equal(requests.filter(({ path }) => path === "/api/dashboard/kpis").length, 0);
	await submit();
	assert.equal(requests.filter(({ path }) => path === "/api/dashboard/kpis").length, 1);
	assert.ok(document.querySelector(".user-menu svg.user-avatar"));
	assert.equal(document.querySelector(".user-menu-trigger").textContent, "");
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
		["1st Ward", "2nd Ward", "2nd Ward"],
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
	assert.deepEqual(options, ["Stake", "1st Ward", "2nd Ward"]);

	await act(async () => {
		select.value = "2nd";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	assert.ok(requests.some(({ path }) => path === "/api/dashboard/kpis?ward=2nd"));
	const secondWardCards = [...document.querySelectorAll(".kpi-card")].map((c) => c.textContent);
	assert.match(secondWardCards[0], /Total People10/);
	assert.match(secondWardCards[2], /Temple Complete %66\.7%/);
	assert.deepEqual(
		[...document.querySelectorAll(".people-name")].map((item) => item.textContent),
		["Dimas, Samantha"],
	);

	await act(async () => {
		select.value = "1st";
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
	const firstWardCards = [...document.querySelectorAll(".kpi-card")].map((c) => c.textContent);
	assert.match(firstWardCards[2], /Temple Complete %N\/A/);
});

test("KPI fetch failure displays an error alert", async () => {
	sessionStatus = 200;
	kpiStatus = 500;
	await render();
	await submit();
	assert.equal(document.querySelector("[role='alert']").textContent, "Unable to load metrics.");
	assert.equal(document.querySelectorAll(".kpi-card").length, 0);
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
