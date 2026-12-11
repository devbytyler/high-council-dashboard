export type Unit = {
	id: number;
	name: string;
	parent_id: number | null;
	assigned: number;
	can_manage: number;
};

export type Access = {
	units: Unit[];
	root: Unit;
	readable: Set<number>;
	manageable: Set<number>;
	visible: Set<number>;
	leaves: Unit[];
};

export async function loadAccess(db: D1Database, email: string): Promise<Access> {
	const result = await db
		.prepare(
			`SELECT u.id, u.name, u.parent_id,
			 EXISTS (SELECT 1 FROM calling c JOIN assignment a ON a.calling_id = c.id
			          WHERE a.unit_id = u.id AND a.email = ?) AS assigned,
			 EXISTS (SELECT 1 FROM calling c JOIN assignment a ON a.calling_id = c.id
			          WHERE a.unit_id = u.id AND a.email = ? AND c.can_manage = 1) AS can_manage
			 FROM unit u`,
		)
		.bind(email, email)
		.all<Unit>();
	const units = result.results;
	const byId = new Map(units.map((unit) => [unit.id, unit]));
	const roots = units.filter((unit) => unit.parent_id === null);
	if (roots.length !== 1) throw new Error("Invalid unit hierarchy.");
	const children = new Set(
		units.flatMap((unit) => (unit.parent_id === null ? [] : [unit.parent_id])),
	);
	const leaves = units.filter((unit) => !children.has(unit.id));
	if (new Set(leaves.map((unit) => unit.name)).size !== leaves.length) {
		throw new Error("Duplicate leaf unit names.");
	}
	const readable = new Set<number>();
	const manageable = new Set<number>();
	const visible = new Set<number>();
	for (const unit of units) {
		const seen = new Set<number>();
		let current: Unit | undefined = unit;
		while (current) {
			if (seen.has(current.id)) throw new Error("Cyclic unit hierarchy.");
			seen.add(current.id);
			if (current.assigned) readable.add(unit.id);
			if (current.can_manage) manageable.add(unit.id);
			if (unit.assigned) visible.add(current.id);
			if (current.parent_id === null) break;
			current = byId.get(current.parent_id);
			if (!current) throw new Error("Missing parent unit.");
		}
		if (!seen.has(roots[0].id)) throw new Error("Disconnected unit hierarchy.");
	}
	for (const id of readable) visible.add(id);
	return { units, root: roots[0], readable, manageable, visible, leaves };
}

export function isValidEmail(email: string): boolean {
	return email.length <= 254 && /^[!-~]+$/.test(email) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isDescendant(unit: Unit, ancestorId: number, byId: Map<number, Unit>): boolean {
	let current: Unit | undefined = unit;
	while (current) {
		if (current.id === ancestorId) return true;
		current = current.parent_id === null ? undefined : byId.get(current.parent_id);
	}
	return false;
}
