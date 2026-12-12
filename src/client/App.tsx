import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
	Ban,
	Calendar,
	Check,
	ChevronDown,
	CircleUserRound,
	Hourglass,
	LogOut,
	PanelRightClose,
	PanelRightOpen,
	PersonSwimming,
} from "lucide-react";
import { useLoginTurnstile } from "./useLoginTurnstile.ts";
import "./App.css";

type Unit = { id: number; name: string };
type User = { email: string; assignedUnits: Unit[] };
type Assignment = { calling: string; email: string };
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
	units: Unit[];
	selectedUnit: number;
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
	people?: PersonSummary[];
	assignments?: Assignment[];
};

function readLinkError() {
	const query = new URLSearchParams(window.location.search);
	const error = query.get("error");
	if (query.get("login") !== "link" || !error) return "";
	return error === "UNAVAILABLE"
		? "Unable to verify your sign-in link. Please try again."
		: "This sign-in link is no longer valid. Request a new one below.";
}

async function readUser(response: Response): Promise<User> {
	const data = (await response.json()) as Partial<User> & { error?: string };
	if (!response.ok) {
		throw new Error(data.error ?? "Unable to connect. Please try again.");
	}
	if (
		typeof data.email !== "string" ||
		!Array.isArray(data.assignedUnits) ||
		data.assignedUnits.length === 0 ||
		!data.assignedUnits.every(
			(unit) => unit && typeof unit.id === "number" && typeof unit.name === "string",
		)
	) {
		throw new Error("Unable to check access. Please try again.");
	}
	return { email: data.email, assignedUnits: data.assignedUnits };
}

async function readKpis(response: Response): Promise<StakeKpis> {
	const data = (await response.json()) as Partial<StakeKpis> & { error?: string };
	if (!response.ok) {
		throw new Error(data.error ?? "Unable to load dashboard metrics.");
	}
	if (
		typeof data.totalPeople !== "number" ||
		!Array.isArray(data.wards) ||
		!Array.isArray(data.units) ||
		typeof data.selectedUnit !== "number" ||
		(data.people !== undefined && !Array.isArray(data.people)) ||
		(data.people !== undefined &&
			(!Array.isArray(data.assignments) ||
				!data.assignments.every(
					(assignment) =>
						assignment &&
						typeof assignment.calling === "string" &&
						typeof assignment.email === "string",
				))) ||
		(data.people === undefined && data.assignments !== undefined) ||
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

function formatWard(ward: string) {
	const name = ward.trim();
	return /\bward$/i.test(name) ? name : `${name} Ward`;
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
	const [linkSent, setLinkSent] = useState(false);
	const [checking, setChecking] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(readLinkError);
	const [kpis, setKpis] = useState<StakeKpis | null>(null);
	const [selectedUnit, setSelectedUnit] = useState("");
	const [recentConvertOnly, setRecentConvertOnly] = useState(false);
	const [templeEligibleOnly, setTempleEligibleOnly] = useState(false);
	const [openConvertTooltipId, setOpenConvertTooltipId] = useState<string | null>(null);
	const [loadingKpis, setLoadingKpis] = useState(false);
	const [kpiError, setKpiError] = useState("");
	const [userMenuOpen, setUserMenuOpen] = useState(false);
	const [directoryOpen, setDirectoryOpen] = useState(true);
	const userMenuRef = useRef<HTMLDivElement>(null);
	const turnstile = useLoginTurnstile(!checking && !user);
	const activeUnit =
		selectedUnit || (user?.assignedUnits.length === 1 ? String(user.assignedUnits[0].id) : "");
	const directoryAvailable =
		!loadingKpis &&
		!kpiError &&
		kpis !== null &&
		String(kpis.selectedUnit) === activeUnit &&
		kpis.assignments !== undefined;
	const assignmentsByCalling = new Map<string, string[]>();
	for (const assignment of kpis?.assignments ?? []) {
		const emails = assignmentsByCalling.get(assignment.calling);
		if (emails) emails.push(assignment.email);
		else assignmentsByCalling.set(assignment.calling, [assignment.email]);
	}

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
						setUser(previousUser);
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
			setSelectedUnit("");
			setRecentConvertOnly(false);
			setTempleEligibleOnly(false);
			setKpiError("");
			setLoadingKpis(false);
			return;
		}
		if (!activeUnit) return;
		const controller = new AbortController();
		const url = `/api/dashboard/kpis?unit=${encodeURIComponent(activeUnit)}`;
		setLoadingKpis(true);
		setKpiError("");
		fetch(url, { signal: controller.signal })
			.then(async (response) => {
				if (response.status === 401) {
					if (!controller.signal.aborted) setUser(null);
					return;
				}
				const data = await readKpis(response);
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
	}, [user, activeUnit]);

	async function signIn(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || !turnstile.token) return;
		setBusy(true);
		setLinkSent(false);
		setError("");
		try {
			const response = await fetch("/api/login", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email,
					"cf-turnstile-response": turnstile.token,
				}),
			});
			if (!response.ok) {
				const data = (await response.json()) as { error?: string };
				throw new Error(data.error ?? "Unable to request a sign-in link. Please try again.");
			}
			setLinkSent(true);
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
			setLinkSent(false);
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
								aria-label="Filter by unit"
								className="filter-select"
								value={activeUnit}
								onChange={(event) => setSelectedUnit(event.target.value)}
								disabled={!kpis && !!activeUnit && (!kpiError || user.assignedUnits.length === 1)}
							>
								{!activeUnit && <option value="">Choose a unit</option>}
								{!kpis && activeUnit && (!kpiError || user.assignedUnits.length === 1) && (
									<option value={activeUnit}>
										{kpiError ? "Units unavailable" : "Loading units..."}
									</option>
								)}
								{(
									kpis?.units ??
									(!activeUnit || (kpiError && user.assignedUnits.length > 1)
										? user.assignedUnits
										: [])
								).map((unit) => (
									<option key={unit.id} value={unit.id}>
										{unit.name}
									</option>
								))}
							</select>
							<ChevronDown className="filter-select-icon" size={16} aria-hidden="true" />
						</div>

						{directoryAvailable && (
							<button
								type="button"
								className="directory-toggle"
								aria-label={directoryOpen ? "Hide Unit Info" : "Show Unit Info"}
								aria-expanded={directoryOpen}
								aria-controls="directory-panel"
								title={directoryOpen ? "Hide Unit Info" : "Show Unit Info"}
								onClick={() => setDirectoryOpen((open) => !open)}
							>
								{directoryOpen ? (
									<PanelRightClose size={18} aria-hidden="true" />
								) : (
									<PanelRightOpen size={18} aria-hidden="true" />
								)}
							</button>
						)}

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

				<div
					className={`dashboard-content${directoryAvailable && directoryOpen ? " has-directory" : ""}`}
				>
					{!activeUnit ? (
						<p>Choose an assigned unit to view the dashboard.</p>
					) : loadingKpis || (kpis && String(kpis.selectedUnit) !== activeUnit && !kpiError) ? (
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

					{!loadingKpis &&
						!kpiError &&
						kpis &&
						String(kpis.selectedUnit) === activeUnit &&
						!kpis.people && (
							<p className="access-message">
								You do not have access to the full details of {kpis.scope}.
							</p>
						)}

					{!loadingKpis &&
					!kpiError &&
					kpis &&
					String(kpis.selectedUnit) === activeUnit &&
					kpis.people
						? (() => {
								const visiblePeople = kpis.people.filter(
									(person) =>
										(!recentConvertOnly || person.convert) &&
										(!templeEligibleOnly || person.templeEligible),
								);
								const peopleByWard = new Map<string, PersonSummary[]>();
								for (const person of visiblePeople) {
									const group = peopleByWard.get(person.ward);
									if (group) group.push(person);
									else peopleByWard.set(person.ward, [person]);
								}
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
											[...peopleByWard].map(([ward, people]) => (
												<section className="people-group" key={ward} aria-label={formatWard(ward)}>
													<h3 className="people-ward">{formatWard(ward)}</h3>
													<ul className="people-list">
														{people.map((person) => {
															const tooltipOpen = openConvertTooltipId === person.id;
															const convertLabel = person.convert
																? formatConvertTooltip(person.baptismDate)
																: "";
															return (
																<li key={person.id} className="people-item">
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
																				<Hourglass
																					size={11}
																					strokeWidth={2.25}
																					aria-hidden="true"
																				/>
																			)}
																			<span>Temple</span>
																		</span>
																	</div>
																</li>
															);
														})}
													</ul>
												</section>
											))
										)}
									</section>
								);
							})()
						: null}

					{directoryAvailable && kpis?.assignments && (
						<aside
							id="directory-panel"
							className={`directory-panel${directoryOpen ? "" : " is-collapsed"}`}
							aria-label="Unit Info"
						>
							<div className="directory-header">
								<div>
									<h2>Unit Info</h2>
									<p>{kpis.scope}</p>
								</div>
							</div>
							{kpis.assignments.length ? (
								<ul className="directory-list">
									{[...assignmentsByCalling].map(([calling, emails]) => (
										<li key={calling} className="directory-item">
											<strong>{calling}</strong>
											<ul className="directory-emails">
												{emails.map((email) => (
													<li key={email}>{email}</li>
												))}
											</ul>
										</li>
									))}
								</ul>
							) : (
								<p className="directory-note">No assignments for this unit.</p>
							)}
						</aside>
					)}
				</div>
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
					<p>Enter your approved email address to receive a sign-in link.</p>
					{linkSent && (
						<p role="status">
							If your email is approved, a sign-in link is on its way. Open it in the browser you
							want to stay signed in to.
						</p>
					)}
					<form onSubmit={signIn}>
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
							onChange={(event) => {
								setEmail(event.target.value);
								setLinkSent(false);
								setError("");
							}}
							disabled={busy}
							aria-describedby={error ? "access-error" : undefined}
						/>
						<div ref={turnstile.containerRef} />
						{turnstile.error ? (
							<p role="alert">{turnstile.error}</p>
						) : (
							!turnstile.token && !busy && <p role="status">Verifying your browser...</p>
						)}
						<button type="submit" disabled={busy || !turnstile.token}>
							{busy ? "Sending..." : linkSent ? "Send another sign-in link" : "Send sign-in link"}
						</button>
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
