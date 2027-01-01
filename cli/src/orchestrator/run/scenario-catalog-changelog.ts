import { keyOf } from './scenario-catalog-parse.ts';

// The changelog side of scenario-catalog-guard: which scenarios the run's `.aidd/CHANGELOG.md` entry
// documents as corrected or retired, and the line that takes back what an entry says of the others.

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

// `- {id}: {what changed}, because {source}`: both the change and the reason must say something.
const DOCUMENTED_ITEM = /^\s*-\s*(?:scenario\s+)?(.+?):\s+(.*?[a-z0-9].*?),?\s+because\s+(.*)$/i;

/** A list item's scenario id: '' when it lacks a change or a reason, undefined when not an item. */
function listItemId(line: string): string | undefined {
	if (!/^\s*-\s/.test(line)) return undefined;
	const item = DOCUMENTED_ITEM.exec(line);
	if (item === null || !/[a-z0-9]/i.test(item[3] ?? '')) return '';
	return keyOf(item[1] ?? '');
}

/**
 * Join each wrapped list item's indented continuation lines onto it, so an item that wraps after
 * "because" (as Prettier-formatted Markdown does) reads as one line. A new `-` item is not folded.
 */
function foldContinuations(lines: readonly string[]): string[] {
	const folded: string[] = [];
	for (const line of lines) {
		const continues = /^\s+\S/.test(line) && !/^\s*[-*]\s/.test(line) && folded.length > 0;
		if (continues) folded[folded.length - 1] = `${folded.at(-1)} ${line.trim()}`;
		else folded.push(line);
	}
	return folded;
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
	const added = foldContinuations(
		addedLines(before ?? '', after).filter((line) => line.trim() !== ''),
	);
	const documented = new Set<string>();
	added.forEach((line, index) => {
		if (!/corrected or retired/i.test(line)) return;
		for (const id of listAfter(added, index + 1)) documented.add(id);
	});
	return documented;
}

/**
 * The changelog with `note` at the end of each entry in which the run wrote about scenarios, so an
 * entry doesn't go on saying "corrected" about a scenario that was put back.
 * @param before The changelog before the iteration, or null when there was none.
 * @param after The changelog the run left.
 * @param note The paragraph to add.
 * @returns The changelog with the note, or undefined when the run wrote nothing about scenarios.
 */
export function withScenarioNote(
	before: null | string,
	after: string,
	note: string,
): string | undefined {
	const claims = new Set(
		addedLines(before ?? '', after).filter((line) => /scenario/i.test(line)),
	);
	const entries = (text: string): string[] => text.split(/^(?=## )/m);
	const earlier = new Set(entries(before ?? '').map((entry) => entry.trimEnd()));
	const ending = after.includes('\r\n') ? '\r\n' : '\n';
	let noted = false;
	const next = entries(after).map((entry, index, all) => {
		const claimed = entry.split(/\r?\n/).some((line) => claims.has(line));
		if (!claimed || earlier.has(entry.trimEnd())) return entry;
		noted = true;
		const gap = index < all.length - 1 ? ending : '';
		return `${entry.trimEnd()}${ending}${ending}${note}${ending}${gap}`;
	});
	return noted ? next.join('') : undefined;
}
