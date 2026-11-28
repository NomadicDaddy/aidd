// Pure parsing for scenario-catalog-guard: read a testing-scenarios.md catalogue, find the existing
// scenarios a new version drops or narrows, and find the ones the run's changelog entry documents.

export interface ScenarioLoss {
	/** The scenario's number, or a table row's first cell. */
	id: string;
	kind: 'narrowed' | 'omitted';
	/** Backticked values the old scenario named that appear nowhere in the new catalogue. */
	lostValues: string[];
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();
const keyOf = (id: string): string => collapse(id).toLowerCase();

// `N. text`, then any indented continuation lines.
const NUMBERED_ITEM = /^(\d+)\.[ \t]+(.*(?:\r?\n[ \t]+\S.*)*)/gm;

function numberedItems(text: string): [string, string][] {
	return [...text.matchAll(NUMBERED_ITEM)].map((match) => [match[1] ?? '', match[2] ?? '']);
}

function tableCells(line: string | undefined): string[] | undefined {
	if (line === undefined || !/^\s*\|/.test(line)) return undefined;
	const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	return inner.split('|').map((cell) => cell.trim());
}

// GFM's delimiter row: each cell is one or more hyphens, with an optional colon at either end.
const isSeparator = (cells: string[] | undefined): boolean =>
	cells !== undefined && cells.every((cell) => /^:?-+:?$/.test(cell));

/** A table data row as [first cell, the rest]; headers (rows above a separator) are skipped. */
function tableRow(lines: readonly string[], index: number): [string, string] | undefined {
	const cells = tableCells(lines[index]);
	if (cells === undefined || cells.length < 2 || isSeparator(cells)) return undefined;
	if (isSeparator(tableCells(lines[index + 1]))) return undefined;
	const id = cells[0];
	if (!id) return undefined;
	return [id, cells.slice(1).join(' | ')];
}

function tableRows(text: string): [string, string][] {
	const lines = text.split(/\r?\n/);
	return lines.flatMap((_, index) => {
		const row = tableRow(lines, index);
		return row === undefined ? [] : [row];
	});
}

/**
 * Scenarios by id, each as its whitespace-collapsed text without the id. A numbered item is keyed
 * by its number, and a table row by its first cell.
 */
export function parseScenarios(text: string): Map<string, string> {
	const scenarios = new Map<string, string>();
	for (const [id, body] of [...numberedItems(text), ...tableRows(text)]) {
		if (!scenarios.has(keyOf(id))) scenarios.set(keyOf(id), collapse(body));
	}
	return scenarios;
}

const backtickedValues = (text: string): string[] =>
	[...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');

/**
 * The existing scenarios a new catalogue drops or narrows. A scenario is omitted when its id is
 * gone, and narrowed when a backticked value it named appears nowhere in the new catalogue or its
 * text under the same id got shorter. Scenarios the new catalogue adds are not losses.
 */
export function findScenarioLosses(before: string, after: null | string): ScenarioLoss[] {
	const newScenarios = after === null ? new Map<string, string>() : parseScenarios(after);
	const losses: ScenarioLoss[] = [];
	for (const [id, oldText] of parseScenarios(before)) {
		const newText = newScenarios.get(id);
		const lostValues = backtickedValues(oldText).filter(
			(value) => after === null || !after.includes(`\`${value}\``),
		);
		if (newText === undefined) losses.push({ id, kind: 'omitted', lostValues });
		else if (lostValues.length > 0 || newText.length < oldText.length) {
			losses.push({ id, kind: 'narrowed', lostValues });
		}
	}
	return losses;
}

const LCS_CELL_LIMIT = 4_000_000;
const cell = (table: Uint32Array, index: number): number => table[index] ?? 0;

function commonEnds(a: readonly string[], b: readonly string[]) {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA -= 1;
		endB -= 1;
	}
	return { endA, endB, start };
}

/** table[i * (b.length + 1) + j] is the longest common subsequence of a[i..] and b[j..]. */
function lcsTable(a: readonly string[], b: readonly string[]): Uint32Array {
	const width = b.length + 1;
	const table = new Uint32Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i -= 1) {
		for (let j = b.length - 1; j >= 0; j -= 1) {
			const here = i * width + j;
			table[here] =
				a[i] === b[j]
					? cell(table, here + width + 1) + 1
					: Math.max(cell(table, here + width), cell(table, here + 1));
		}
	}
	return table;
}

function unmatchedLines(a: readonly string[], b: readonly string[], table: Uint32Array): string[] {
	const width = b.length + 1;
	const added: string[] = [];
	let i = 0;
	let j = 0;
	while (j < b.length) {
		const here = i * width + j;
		if (i < a.length && a[i] === b[j]) {
			i += 1;
			j += 1;
		} else if (i < a.length && cell(table, here + width) >= cell(table, here + 1)) {
			i += 1;
		} else {
			added.push(b[j] ?? '');
			j += 1;
		}
	}
	return added;
}

/**
 * The lines of `after` that are not in `before`, in order, by a line diff: the common prefix and
 * suffix are trimmed, then the middle is aligned by longest common subsequence. A repeated heading
 * in a new entry is therefore new even though the same text appears in an older one.
 */
export function addedLines(before: string, after: string): string[] {
	const oldLines = before === '' ? [] : before.split(/\r?\n/);
	const newLines = after.split(/\r?\n/);
	const { endA, endB, start } = commonEnds(oldLines, newLines);
	const a = oldLines.slice(start, endA);
	const b = newLines.slice(start, endB);
	if (a.length === 0 || b.length === 0) return b;
	// A middle too large to align (a rewritten changelog) keeps only lines the old middle lacks.
	if (a.length * b.length > LCS_CELL_LIMIT) return b.filter((line) => !a.includes(line));
	return unmatchedLines(a, b, lcsTable(a, b));
}

/** A list item's scenario id: '' when it gives no reason, undefined when it isn't an item. */
function listItemId(line: string): string | undefined {
	const item = /^\s*-\s*(?:scenario\s+)?(.+?):\s(.*)$/i.exec(line);
	if (item === null) return undefined;
	return /\bbecause\b/i.test(item[2] ?? '') ? keyOf(item[1] ?? '') : '';
}

function listAfter(lines: readonly string[], from: number): string[] {
	const ids: string[] = [];
	for (const line of lines.slice(from)) {
		const id = listItemId(line);
		if (id === undefined) break;
		if (id !== '') ids.push(id);
	}
	return ids;
}

/**
 * Scenario ids the run documented: items under a "Corrected or retired" line in the text it added
 * to `.aidd/CHANGELOG.md`, each `- {id}: {what changed}, because {source}`.
 */
export function documentedScenarioChanges(
	before: null | string,
	after: null | string,
): Set<string> {
	if (after === null) return new Set();
	const added = addedLines(before ?? '', after).filter((line) => line.trim() !== '');
	const documented = new Set<string>();
	added.forEach((line, index) => {
		if (!/corrected or retired/i.test(line)) return;
		for (const id of listAfter(added, index + 1)) documented.add(id);
	});
	return documented;
}
