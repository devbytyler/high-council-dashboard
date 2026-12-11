export type PersonRecord = {
	ward: string;
	name: string;
	age: number | null;
	gender: string;
	convert: boolean;
	baptismDate: string;
	priesthood: string;
	pde: string;
	pdeDate: string;
	temple: string;
	templeDate: string;
	notes: string;
};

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

export type StakeKpis = {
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

function parseCsvRows(csvText: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let inQuotes = false;

	for (let i = 0; i < csvText.length; i++) {
		const char = csvText[i];
		if (inQuotes) {
			if (char === '"') {
				if (csvText[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				field += char;
			}
		} else if (char === '"') {
			inQuotes = true;
		} else if (char === ",") {
			row.push(field);
			field = "";
		} else if (char === "\r" || char === "\n") {
			if (char === "\r" && csvText[i + 1] === "\n") {
				i++;
			}
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else {
			field += char;
		}
	}

	if (field.length > 0 || row.length > 0) {
		row.push(field);
		rows.push(row);
	}

	return rows;
}

export function parseTempleFocusCsv(csvText: string): PersonRecord[] {
	const rows = parseCsvRows(csvText);
	if (rows.length <= 1) return [];

	const records: PersonRecord[] = [];
	for (const cols of rows.slice(1)) {
		const ward = (cols[0] ?? "").trim();
		const name = (cols[1] ?? "").trim();
		// Skip blank lines and spreadsheet summary/footer rows without a person name.
		if (!name) continue;
		if (!ward) throw new Error("A person is missing a ward.");

		const rawAge = (cols[2] ?? "").trim();
		const parsedAge = rawAge ? Number(rawAge) : Number.NaN;

		records.push({
			ward,
			name,
			age: Number.isFinite(parsedAge) ? parsedAge : null,
			gender: (cols[3] ?? "").trim(),
			convert: (cols[4] ?? "").trim().toUpperCase() === "TRUE",
			baptismDate: (cols[5] ?? "").trim(),
			priesthood: (cols[6] ?? "").trim(),
			pde: (cols[7] ?? "").trim(),
			pdeDate: (cols[8] ?? "").trim(),
			temple: (cols[9] ?? "").trim(),
			templeDate: (cols[10] ?? "").trim(),
			notes: (cols[11] ?? "").trim(),
		});
	}

	return records;
}

function roundPercent(numerator: number, denominator: number): number {
	if (denominator === 0) return 0;
	return Math.round((numerator / denominator) * 10000) / 100;
}

function listWards(records: PersonRecord[]): string[] {
	return [...new Set(records.map((record) => record.ward))].sort((a, b) =>
		a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
	);
}

export function computeStakeKpis(records: PersonRecord[], ward?: string): StakeKpis {
	const wards = listWards(records);
	const filtered = ward ? records.filter((person) => person.ward === ward) : records;
	const totalPeople = filtered.length;

	let pdeComplete = 0;
	let pdePlanned = 0;
	let pdeDeferred = 0;

	let templeComplete = 0;
	let templePlanned = 0;
	let templeEligible = 0;
	let templeNotYetEligible = 0;

	for (const person of filtered) {
		const pdeStatus = person.pde.toLowerCase();
		if (pdeStatus === "yes") pdeComplete++;
		else if (pdeStatus === "planned") pdePlanned++;
		else if (pdeStatus === "defer") pdeDeferred++;

		const templeStatus = person.temple.toLowerCase();
		if (!templeStatus || templeStatus === "not yet eligible") {
			templeNotYetEligible++;
		} else {
			templeEligible++;
			if (templeStatus === "yes") templeComplete++;
			else if (templeStatus === "planned") templePlanned++;
		}
	}

	return {
		scope: ward ? `${ward} Ward` : "Stake",
		selectedWard: ward ?? null,
		wards,
		totalPeople,
		pde: {
			complete: pdeComplete,
			total: totalPeople,
			percent: roundPercent(pdeComplete, totalPeople),
			planned: pdePlanned,
			deferred: pdeDeferred,
		},
		temple: {
			complete: templeComplete,
			eligible: templeEligible,
			percent: roundPercent(templeComplete, templeEligible),
			planned: templePlanned,
			notYetEligible: templeNotYetEligible,
		},
		people: filtered
			.map((person, index) => {
				const pdeStatus = person.pde.toLowerCase();
				const templeStatus = person.temple.toLowerCase();
				return {
					id: `${person.ward}-${index}`,
					name: person.name,
					ward: person.ward,
					convert: person.convert,
					baptismDate: person.baptismDate,
					pdeComplete: pdeStatus === "yes",
					pdePlanned: pdeStatus === "planned",
					pdeDeferred: pdeStatus === "defer",
					templeComplete: templeStatus === "yes",
					templeEligible: Boolean(templeStatus && templeStatus !== "not yet eligible"),
				};
			})
			.sort(
				(a, b) =>
					a.ward.localeCompare(b.ward, undefined, { numeric: true, sensitivity: "base" }) ||
					a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
			),
	};
}
