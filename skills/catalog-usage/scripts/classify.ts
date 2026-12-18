// Pure classification and rendering for the catalog-usage report. The script that gathers the
// inputs is catalog-usage.ts; sources.ts reads the references.

export type ItemKind = 'recipe' | 'skill';

/** Where a reference to a catalog item comes from. `docs` alone never makes an item referenced. */
export type SourceKind =
	'contract' | 'director' | 'docs' | 'guideline' | 'maturity' | 'recipe' | 'system';

export interface ReferenceSource {
	kind: SourceKind;
	/** The referencing recipe, skill or file, or the list's name. */
	name: string;
}

export interface CatalogItem {
	category?: string | undefined;
	id: string;
	kind: ItemKind;
}

/** One item's telemetry: launches inside the window, and its newest recorded launch ever. */
export interface UsageFact {
	lastUsedAt: null | number;
	launches: number;
}

/** Whether the window's counts are complete, and why or why not. */
export interface WindowCoverage {
	complete: boolean;
	days: number;
	note: string;
}

export type Disposition = 'candidate-for-retirement' | 'document-as-specialist' | 'keep';

export interface InventoryRow {
	category?: string | undefined;
	disposition: Disposition;
	id: string;
	kind: ItemKind;
	/** Newest recorded launch, or null for unknown. `never` is not emitted: no source proves when an id first became launchable. */
	lastInvoked: null | number;
	/** Launches in the window, or null when the window is not covered. */
	launches: null | number;
	reason: string;
	referenced: boolean;
	sources: ReferenceSource[];
	specialist: boolean;
}

/**
 * Guideline-library skills: style and practice contracts that other skills and agents apply
 * without launching them, so zero launches is expected and they always count as referenced.
 */
export const GUIDELINE_LIBRARY: readonly string[] = [
	'12-factor-guidelines',
	'humanize-docs',
	'prompt-guidelines',
];

/**
 * Referenced means a source other than docs names the item.
 * @param sources The item's references.
 * @returns Whether it is referenced.
 */
export function isReferenced(sources: readonly ReferenceSource[]): boolean {
	return sources.some((source) => source.kind !== 'docs');
}

/**
 * Specialist means the only references are exactly one recipe, or docs alone. Any maturity,
 * Director, system, contract or guideline reference makes it general, and with no reference at
 * all `referenced: no` already says so. Independent of launches.
 * @param sources The item's references.
 * @returns Whether it is a specialist item.
 */
export function isSpecialist(sources: readonly ReferenceSource[]): boolean {
	if (sources.length === 0) return false;
	const nonDocs = sources.filter((source) => source.kind !== 'docs');
	if (nonDocs.length === 0) return true;
	if (!nonDocs.every((source) => source.kind === 'recipe')) return false;
	return new Set(nonDocs.map((source) => source.name)).size === 1;
}

function describeSources(sources: readonly ReferenceSource[]): string {
	return sources.map((source) => `${source.kind}: ${source.name}`).join('; ');
}

function disposition(
	row: Omit<InventoryRow, 'disposition' | 'reason'>,
	recorded: number,
	window: WindowCoverage,
): Pick<InventoryRow, 'disposition' | 'reason'> {
	if (recorded > 0) {
		const qualifier = window.complete ? '' : ' (at least; the window is not fully covered)';
		return {
			disposition: 'keep',
			reason: `${recorded} panel launches in the last ${window.days} days${qualifier}`,
		};
	}
	if (row.referenced && !row.specialist) {
		return { disposition: 'keep', reason: `referenced by ${describeSources(row.sources)}` };
	}
	if (row.specialist) {
		return {
			disposition: 'document-as-specialist',
			reason: `only ${describeSources(row.sources)} references it`,
		};
	}
	if (window.complete) {
		return {
			disposition: 'candidate-for-retirement',
			reason: `unreferenced, with no panel launches in a covered ${window.days}-day window`,
		};
	}
	return {
		disposition: 'keep',
		reason: 'unreferenced, but its launches are unknown, and retirement needs a covered window',
	};
}

/** The two server values `/api/v1/telemetry/resources` returns with its counts. */
export interface ServerWindow {
	coveredSince: null | number;
	windowStart: null | number;
}

/** One resource row from `/api/v1/telemetry/resources`, reduced to what the report reads. */
export interface ResourceRow {
	lastUsedAt: null | number;
	resourceId: string;
	resourceType: string;
	total: number;
}

/** The largest epoch-ms value a JavaScript Date can hold, either side of 1970. */
const MAX_DATE_MS = 8_640_000_000_000_000;

/**
 * Whether a value is an epoch-ms instant a Date can format.
 * @param value The value from the panel.
 * @returns True for a finite number within the Date range.
 */
export function isInstant(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_DATE_MS;
}

/**
 * Read the two coverage values from a `/resources` response. A panel that predates them, or any
 * value that is not an instant a Date can hold, reads as null, so coverage is unknown.
 * @param body The response's coverage fields.
 * @param body.coveredSince The boundary the server trusts.
 * @param body.windowStart The window start the server applied.
 * @returns The server window.
 */
export function serverWindow(body: {
	coveredSince?: unknown;
	windowStart?: unknown;
}): ServerWindow {
	const instant = (value: unknown): null | number => (isInstant(value) ? value : null);
	return { coveredSince: instant(body.coveredSince), windowStart: instant(body.windowStart) };
}

function formatInstant(epochMs: number): string {
	return new Date(epochMs).toISOString().replace('T', ' ').slice(0, 16);
}

/**
 * Decide whether the window's counts are complete, from the server's own values only, never the
 * local clock: complete when coverage is known and starts at or before the window.
 * @param days The window length.
 * @param server The server's boundary and window start, or the reason telemetry was unreachable.
 * @returns The coverage decision and its note for the report header.
 */
export function windowCoverage(days: number, server: ServerWindow | string): WindowCoverage {
	if (typeof server === 'string') {
		return {
			complete: false,
			days,
			note: `Telemetry was unreachable (${server}), so every telemetry column reads \`unknown\`.`,
		};
	}
	const { coveredSince, windowStart } = server;
	if (coveredSince === null || windowStart === null) {
		return {
			complete: false,
			days,
			note: 'The panel reports no coverage boundary, so launch counts read `unknown`.',
		};
	}
	if (coveredSince <= windowStart) {
		return {
			complete: true,
			days,
			note: `Recorded history is complete from ${formatInstant(coveredSince)} UTC, before the window starts at ${formatInstant(windowStart)} UTC.`,
		};
	}
	return {
		complete: false,
		days,
		note: `Recorded history is complete only from ${formatInstant(coveredSince)} UTC, after the window starts at ${formatInstant(windowStart)} UTC, so launch counts read \`unknown\`.`,
	};
}

/**
 * Merge window counts with all-time last launches, per item.
 * @param windowRows Rows for the window.
 * @param allRows Rows for all retained history.
 * @param key Builds the item key from a resource type and id.
 * @returns Usage keyed like the reference index.
 */
export function usageByItem(
	windowRows: readonly ResourceRow[],
	allRows: readonly ResourceRow[],
	key: (kind: ItemKind, id: string) => string,
): Map<string, UsageFact> {
	const usage = new Map<string, UsageFact>();
	const kindOf = (type: string): ItemKind | undefined =>
		type === 'recipe' || type === 'skill' ? type : undefined;
	for (const row of allRows) {
		const kind = kindOf(row.resourceType);
		if (kind) usage.set(key(kind, row.resourceId), { lastUsedAt: row.lastUsedAt, launches: 0 });
	}
	for (const row of windowRows) {
		const kind = kindOf(row.resourceType);
		if (!kind) continue;
		const existing = usage.get(key(kind, row.resourceId));
		usage.set(key(kind, row.resourceId), {
			lastUsedAt: existing?.lastUsedAt ?? row.lastUsedAt,
			launches: row.total,
		});
	}
	return usage;
}

/**
 * Classify one catalog item. Every column is independent, and retirement needs a known zero.
 * @param item The recipe or skill.
 * @param sources Its references.
 * @param usage Its telemetry, or undefined when none was recorded or telemetry was unreachable.
 * @param window Whether the window's counts are complete.
 * @returns The report row.
 */
export function classifyItem(
	item: CatalogItem,
	sources: readonly ReferenceSource[],
	usage: undefined | UsageFact,
	window: WindowCoverage,
): InventoryRow {
	const recorded = usage?.launches ?? 0;
	const base = {
		category: item.category,
		id: item.id,
		kind: item.kind,
		lastInvoked: usage?.lastUsedAt ?? null,
		launches: window.complete ? recorded : null,
		referenced: isReferenced(sources),
		sources: [...sources],
		specialist: isSpecialist(sources),
	};
	return { ...base, ...disposition(base, recorded, window) };
}
