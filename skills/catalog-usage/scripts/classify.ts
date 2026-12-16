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

/**
 * The window every report uses until launch coverage is proven: never complete, so launch counts
 * and last invoked read unknown and no item is a candidate for retirement.
 */
export const UNPROVEN_WINDOW: WindowCoverage = {
	complete: false,
	days: 90,
	note: 'not proven yet, so panel launches and last invoked read `unknown` and no item is a candidate for retirement.',
};

/**
 * Classify one catalog item. Every column is independent, and retirement needs a known zero.
 * @param item The recipe or skill.
 * @param sources Its references.
 * @param usage Its telemetry, or undefined when none was recorded or none was read.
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
