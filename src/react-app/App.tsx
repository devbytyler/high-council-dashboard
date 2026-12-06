import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
	Ban,
	Calendar,
	Check,
	ChevronDown,
	CircleUserRound,
	Download,
	Hourglass,
	LogOut,
	PersonSwimming,
} from "lucide-react";
import { useLoginTurnstile } from "./useLoginTurnstile.ts";
import "./App.css";

type User = { email: string };
type PersonSummary = {
	id: string;
	name: string;
	ward: string;
	convert: boolean;
	baptismDate: string;
	pdeComplete: boolean;
	pdePlanned: boolean;
	pdeDeferred: boolean;
	templeComplete: boolean;
	templeEligible: boolean;
};

type StakeKpis = {
	scope: string;
	selectedWard: string | null;
	wards: string[];
	totalPeople: number;
	pde: {
		complete: number;
		total: number;
		percent: number;
		planned: number;
		deferred: number;
	};
	temple: {
		complete: number;
		eligible: number;
		percent: number;
		planned: number;
		notYetEligible: number;
	};
	people: PersonSummary[];
};

const rememberedEmailKey = "dashboard.rememberedEmail";

function readRememberedEmail() {
	try {
		return localStorage.getItem(rememberedEmailKey) ?? "";
	} catch {
		return "";
	}
}

function storeRememberedEmail(email: string) {
	try {
		if (email) localStorage.setItem(rememberedEmailKey, email);
		else localStorage.removeItem(rememberedEmailKey);
	} catch {
		// Admission still works when browser storage is unavailable.
	}
}

async function readUser(response: Response): Promise<User> {
	const data = (await response.json()) as User & { error?: string };
	if (!response.ok) {
		throw new Error(data.error ?? "Unable to connect. Please try again.");
	}
	return { email: data.email };
}

async function readKpis(response: Response): Promise<StakeKpis> {
	const data = (await response.json()) as Partial<StakeKpis> & { error?: string };
	if (!response.ok) {
		throw new Error(data.error ?? "Unable to load dashboard metrics.");
	}
	if (
		typeof data.totalPeople !== "number" ||
		!Array.isArray(data.wards) ||
		!Array.isArray(data.people) ||
		typeof data.pde?.percent !== "number" ||
		typeof data.temple?.percent !== "number"
	) {
		throw new Error("Unable to load dashboard metrics.");
	}
	return data as StakeKpis;
}

function formatPercent(value: number) {
	return `${value.toFixed(1)}%`;
}

function formatUsername(email: string) {
	return email.split("@")[0] || email;
}

function parseCalendarDate(value: string): Date | null {
	const trimmed = value.trim();
	if (!trimmed) return null;

	const slashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(trimmed);
	if (slashMatch) {
		const month = Number(slashMatch[1]);
		const day = Number(slashMatch[2]);
		const rawYear = Number(slashMatch[3]);
		const year = slashMatch[3].length === 2 ? 2000 + rawYear : rawYear;
		const parsed = new Date(year, month - 1, day);
		if (
			parsed.getFullYear() === year &&
			parsed.getMonth() === month - 1 &&
			parsed.getDate() === day
		) {
			return parsed;
		}
		return null;
	}

	const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
	if (isoMatch) {
		const year = Number(isoMatch[1]);
		const month = Number(isoMatch[2]);
		const day = Number(isoMatch[3]);
		const parsed = new Date(year, month - 1, day);
		if (
			parsed.getFullYear() === year &&
			parsed.getMonth() === month - 1 &&
			parsed.getDate() === day
		) {
			return parsed;
		}
	}

	return null;
}

/** @lintignore App.test.mjs imports this through Vite's ssrLoadModule. */
export function formatConvertTooltip(baptismDate: string, now: Date = new Date()): string {
	const parsed = parseCalendarDate(baptismDate);
	if (!parsed) return "Recent convert";

	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const diffDays = Math.round((today.getTime() - parsed.getTime()) / 86_400_000);
	if (diffDays < 0) return "Recent convert";
	if (diffDays === 0) return "Recent convert, today";
	if (diffDays === 1) return "Recent convert, 1 day ago";
	if (diffDays < 14) return `Recent convert, ${diffDays} days ago`;

	const months =
		(today.getFullYear() - parsed.getFullYear()) * 12 +
		(today.getMonth() - parsed.getMonth()) -
		(today.getDate() < parsed.getDate() ? 1 : 0);

	if (months < 1) {
		const weeks = Math.floor(diffDays / 7);
		return `Recent convert, ${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
	}
	if (months < 12) {
		return `Recent convert, ${months} ${months === 1 ? "month" : "months"} ago`;
	}
	const years = Math.floor(months / 12);
	return `Recent convert, ${years} ${years === 1 ? "year" : "years"} ago`;
}

function App() {
	const [user, setUser] = useState<User | null>(null);
	const [email, setEmail] = useState("");
	const [rememberedEmail, setRememberedEmail] = useState(readRememberedEmail);
	const [checking, setChecking] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [kpis, setKpis] = useState<StakeKpis | null>(null);
	const [selectedWard, setSelectedWard] = useState("");
	const [recentConvertOnly, setRecentConvertOnly] = useState(false);
	const [templeEligibleOnly, setTempleEligibleOnly] = useState(false);
	const [openConvertTooltipId, setOpenConvertTooltipId] = useState<string | null>(null);
	const [loadingKpis, setLoadingKpis] = useState(false);
	const [kpiError, setKpiError] = useState("");
	const [userMenuOpen, setUserMenuOpen] = useState(false);
	const userMenuRef = useRef<HTMLDivElement>(null);
	const turnstile = useLoginTurnstile(!checking && !user);

	useEffect(() => {
		if (!userMenuOpen) return;
		function handlePointerDown(event: MouseEvent) {
			if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
				setUserMenuOpen(false);
			}
		}
		function handleKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape") setUserMenuOpen(false);
		}
		document.addEventListener("mousedown", handlePointerDown);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("mousedown", handlePointerDown);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [userMenuOpen]);

	useEffect(() => {
		if (!openConvertTooltipId) return;
		function handlePointerDown(event: MouseEvent) {
			const target = event.target as HTMLElement | null;
			if (!target?.closest(".convert-indicator-wrap")) {
				setOpenConvertTooltipId(null);
			}
		}
		function handleKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape") setOpenConvertTooltipId(null);
		}
		document.addEventListener("mousedown", handlePointerDown);
		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("mousedown", handlePointerDown);
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [openConvertTooltipId]);

	useEffect(() => {
		const controller = new AbortController();
		fetch("/api/session", { signal: controller.signal })
			.then(async (response) => {
				if (response.status !== 401) {
					const previousUser = await readUser(response);
					if (!controller.signal.aborted) {
						storeRememberedEmail(previousUser.email);
						setRememberedEmail(previousUser.email);
					}
				}
			})
			.catch(() => {
				if (!controller.signal.aborted) {
					setError("Unable to check access. Please try again.");
				}
			})
			.finally(() => {
				if (!controller.signal.aborted) setChecking(false);
			});
		return () => controller.abort();
	}, []);

	useEffect(() => {
		if (!user) {
			// oxlint-disable-next-line react/set-state-in-effect -- Reset dashboard state when no user is signed in.
			setKpis(null);
			setSelectedWard("");
			setRecentConvertOnly(false);
			setTempleEligibleOnly(false);
			setKpiError("");
			setLoadingKpis(false);
			return;
		}
		const controller = new AbortController();
		const url = selectedWard
			? `/api/dashboard/kpis?ward=${encodeURIComponent(selectedWard)}`
			: "/api/dashboard/kpis";
		setLoadingKpis(true);
		setKpiError("");
		fetch(url, { signal: controller.signal })
			.then(readKpis)
			.then((data) => {
				if (!controller.signal.aborted) setKpis(data);
			})
			.catch((err) => {
				if (!controller.signal.aborted) {
					setKpiError(err instanceof Error ? err.message : "Unable to load dashboard metrics.");
				}
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoadingKpis(false);
			});
		return () => controller.abort();
	}, [user, selectedWard]);

	async function signIn(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || !turnstile.token) return;
		setBusy(true);
		setError("");
		try {
			const response = await fetch("/api/login", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email: rememberedEmail || email,
					"cf-turnstile-response": turnstile.token,
				}),
			});
			const admittedUser = await readUser(response);
			storeRememberedEmail(admittedUser.email);
			setRememberedEmail(admittedUser.email);
			setUser(admittedUser);
			setEmail("");
		} catch (error) {
			setError(error instanceof Error ? error.message : "Unable to connect. Please try again.");
		} finally {
			turnstile.reset();
			setBusy(false);
		}
	}

	async function signOut() {
		setBusy(true);
		setError("");
		setUserMenuOpen(false);
		try {
			const response = await fetch("/api/logout", { method: "POST" });
			if (!response.ok) throw new Error("Unable to sign out. Please try again.");
			setUser(null);
		} catch (error) {
			setError(error instanceof Error ? error.message : "Unable to connect. Please try again.");
		} finally {
			setBusy(false);
		}
	}

	if (!checking && user) {
		return (
			<main className="dashboard">
				<header className="dashboard-header">
					<div>
						<p className="eyebrow">Spring Creek South Stake</p>
						<h1>Temple and Family History Dashboard</h1>
					</div>
					<div className="header-actions">
						<div className="filter-select-wrap">
							<select
								id="ward-filter"
								aria-label="Filter by ward"
								className="filter-select"
								value={selectedWard}
								onChange={(event) => setSelectedWard(event.target.value)}
								disabled={loadingKpis && !kpis}
							>
								<option value="">Stake</option>
								{(kpis?.wards ?? []).map((ward) => (
									<option key={ward} value={ward}>
										{ward} Ward
									</option>
								))}
							</select>
							<ChevronDown className="filter-select-icon" size={16} aria-hidden="true" />
						</div>

						<button type="button" className="header-action-btn">
							<Download size={15} aria-hidden="true" />
							<span>Export</span>
						</button>

						<div className="user-menu" ref={userMenuRef}>
							<button
								type="button"
								className="user-menu-trigger"
								aria-label={`Account menu for ${formatUsername(user.email)}`}
								aria-haspopup="menu"
								aria-expanded={userMenuOpen}
								title={user.email}
								onClick={() => setUserMenuOpen((open) => !open)}
								disabled={busy}
							>
								<CircleUserRound className="user-avatar" size={18} aria-hidden="true" />
							</button>
							{userMenuOpen && (
								<div className="user-dropdown" role="menu">
									<div className="user-dropdown-header">
										<p className="user-greeting">
											Hello, <strong>{formatUsername(user.email)}</strong>
										</p>
										<p className="user-dropdown-email">{user.email}</p>
									</div>
									<button
										type="button"
										role="menuitem"
										className="user-dropdown-item"
										onClick={signOut}
										disabled={busy}
									>
										<LogOut size={15} aria-hidden="true" />
										<span>{busy ? "Signing out..." : "Sign out"}</span>
									</button>
								</div>
							)}
						</div>
					</div>
				</header>

				{error && (
					<p id="access-error" role="alert">
						{error}
					</p>
				)}

				{loadingKpis && !kpis ? (
					<p role="status">Loading metrics...</p>
				) : kpiError ? (
					<p role="alert">{kpiError}</p>
				) : kpis ? (
					<section
						aria-label={`${kpis.scope} KPIs`}
						className={`kpi-grid${loadingKpis ? " is-loading" : ""}`}
					>
						<article className="kpi-card">
							<h2 className="kpi-label">Total People</h2>
							<p className="kpi-value">{kpis.totalPeople}</p>
							<p className="kpi-meta">
								{kpis.temple.eligible} temple-eligible · {kpis.temple.notYetEligible} not yet
								eligible
							</p>
						</article>

						<article className="kpi-card">
							<h2 className="kpi-label">PDE Complete %</h2>
							<p className="kpi-value">{formatPercent(kpis.pde.percent)}</p>
							<div
								className="progress-track"
								role="progressbar"
								aria-label="PDE completion"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.round(kpis.pde.percent)}
							>
								<div
									className="progress-fill"
									style={{ width: `${Math.min(100, Math.max(0, kpis.pde.percent))}%` }}
								/>
							</div>
							<p className="kpi-meta">
								{kpis.pde.complete} of {kpis.pde.total} complete · {kpis.pde.planned} planned ·{" "}
								{kpis.pde.deferred} deferred
							</p>
						</article>

						<article className="kpi-card">
							<h2 className="kpi-label">Temple Complete %</h2>
							<p className="kpi-value">
								{kpis.temple.eligible === 0 ? "N/A" : formatPercent(kpis.temple.percent)}
							</p>
							<div
								className="progress-track"
								role="progressbar"
								aria-label="Temple completion"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.round(kpis.temple.percent)}
							>
								<div
									className="progress-fill progress-fill--temple"
									style={{ width: `${Math.min(100, Math.max(0, kpis.temple.percent))}%` }}
								/>
							</div>
							<p className="kpi-meta">
								{kpis.temple.eligible === 0
									? `0 eligible · ${kpis.temple.notYetEligible} not yet eligible`
									: `${kpis.temple.complete} of ${kpis.temple.eligible} eligible · ${kpis.temple.planned} planned`}
							</p>
						</article>
					</section>
				) : null}

				{!kpiError && kpis
					? (() => {
							const visiblePeople = kpis.people.filter(
								(person) =>
									(!recentConvertOnly || person.convert) &&
									(!templeEligibleOnly || person.templeEligible),
							);
							const emptyMessage =
								recentConvertOnly && templeEligibleOnly
									? "No temple-eligible recent converts in this view."
									: recentConvertOnly
										? "No recent converts in this view."
										: templeEligibleOnly
											? "No temple-eligible people in this view."
											: "No people in this view.";
							return (
								<section
									aria-label="People"
									className={`people-section${loadingKpis ? " is-loading" : ""}`}
								>
									<div className="people-header">
										<div className="people-title-group">
											<h2>People</h2>
											<span className="people-count">{visiblePeople.length}</span>
										</div>
										<div className="people-filters">
											<button
												type="button"
												className={`filter-pill${recentConvertOnly ? " is-active" : ""}`}
												aria-pressed={recentConvertOnly}
												onClick={() => setRecentConvertOnly((active) => !active)}
											>
												Recent Convert
											</button>
											<button
												type="button"
												className={`filter-pill${templeEligibleOnly ? " is-active" : ""}`}
												aria-pressed={templeEligibleOnly}
												onClick={() => setTempleEligibleOnly((active) => !active)}
											>
												Temple Eligible
											</button>
										</div>
									</div>
									{visiblePeople.length === 0 ? (
										<p className="people-empty">{emptyMessage}</p>
									) : (
										<ul className="people-list">
											{visiblePeople.map((person) => {
												const tooltipOpen = openConvertTooltipId === person.id;
												const convertLabel = person.convert
													? formatConvertTooltip(person.baptismDate)
													: "";
												return (
													<li key={person.id} className="people-item">
														<span className="people-ward">{person.ward} Ward</span>
														<span className="people-name">{person.name}</span>
														<div className="people-status">
															{person.convert && (
																<span
																	className={`convert-indicator-wrap${tooltipOpen ? " is-open" : ""}`}
																>
																	<button
																		type="button"
																		className="convert-indicator"
																		aria-label={convertLabel}
																		aria-expanded={tooltipOpen}
																		onClick={() =>
																			setOpenConvertTooltipId((current) =>
																				current === person.id ? null : person.id,
																			)
																		}
																	>
																		<PersonSwimming size={16} aria-hidden="true" />
																	</button>
																	<span role="tooltip" className="convert-tooltip">
																		{convertLabel}
																	</span>
																</span>
															)}
															<span
																className={`status-pill status-pill--pde${
																	person.pdeComplete
																		? " is-complete"
																		: person.pdePlanned
																			? " is-planned"
																			: person.pdeDeferred
																				? " is-deferred"
																				: ""
																}`}
																aria-label={
																	person.pdeComplete
																		? "PDE complete"
																		: person.pdePlanned
																			? "PDE planned"
																			: person.pdeDeferred
																				? "PDE deferred"
																				: "PDE incomplete"
																}
																title={
																	person.pdePlanned
																		? "PDE planned"
																		: person.pdeDeferred
																			? "PDE deferred"
																			: undefined
																}
															>
																{person.pdeComplete && (
																	<Check size={12} strokeWidth={2.75} aria-hidden="true" />
																)}
																{person.pdePlanned && (
																	<Calendar size={11} strokeWidth={2.4} aria-hidden="true" />
																)}
																{person.pdeDeferred && (
																	<Ban size={12} strokeWidth={2.5} aria-hidden="true" />
																)}
																<span>PDE</span>
															</span>
															<span
																className={`status-pill status-pill--temple${
																	person.templeComplete
																		? " is-complete"
																		: !person.templeEligible
																			? " is-waiting"
																			: ""
																}`}
																aria-label={
																	person.templeComplete
																		? "Temple complete"
																		: !person.templeEligible
																			? "Temple not yet eligible"
																			: "Temple incomplete"
																}
																title={
																	!person.templeComplete && !person.templeEligible
																		? "Not yet eligible"
																		: undefined
																}
															>
																{person.templeComplete && (
																	<Check size={12} strokeWidth={2.75} aria-hidden="true" />
																)}
																{!person.templeComplete && !person.templeEligible && (
																	<Hourglass size={11} strokeWidth={2.25} aria-hidden="true" />
																)}
																<span>Temple</span>
															</span>
														</div>
													</li>
												);
											})}
										</ul>
									)}
								</section>
							);
						})()
					: null}
			</main>
		);
	}

	return (
		<main className="card">
			<p className="eyebrow">Spring Creek South Stake</p>
			<h1>Temple and Family History Dashboard</h1>
			{checking ? (
				<p role="status">Checking access...</p>
			) : (
				<>
					<p>
						{rememberedEmail
							? "Welcome back. Continue with your remembered email address."
							: "Enter your approved email address to continue."}
					</p>
					<form onSubmit={signIn}>
						{!rememberedEmail && (
							<>
								<label htmlFor="email">Email address</label>
								<input
									id="email"
									name="email"
									type="email"
									autoComplete="email"
									autoCapitalize="none"
									spellCheck={false}
									maxLength={254}
									required
									value={email}
									onChange={(event) => setEmail(event.target.value)}
									disabled={busy}
									aria-describedby={error ? "access-error" : undefined}
								/>
							</>
						)}
						<div ref={turnstile.containerRef} />
						{turnstile.error ? (
							<p role="alert">{turnstile.error}</p>
						) : (
							!turnstile.token && !busy && <p role="status">Verifying your browser...</p>
						)}
						<button type="submit" disabled={busy || !turnstile.token}>
							{busy
								? "Checking..."
								: rememberedEmail
									? `Continue as ${rememberedEmail}`
									: "Continue"}
						</button>
						{rememberedEmail && (
							<button
								type="button"
								className="secondary"
								disabled={busy}
								onClick={() => {
									storeRememberedEmail("");
									setRememberedEmail("");
									setEmail("");
									setError("");
								}}
							>
								Use a different email
							</button>
						)}
					</form>
				</>
			)}
			{error && (
				<p id="access-error" role="alert">
					{error}
				</p>
			)}
		</main>
	);
}

export default App;
