// Pure parsing for scenario-catalog-guard: read a testing-scenarios.md catalogue, find the existing
// scenarios a new version drops or changes, and find the ones the run's changelog entry documents.
// A change to how catalogues are keyed runs `bun run check:scenario-catalogs` over the fleet first.

import { markFences } from './markdown-fences.ts';

export interface ScenarioLoss {
	/** The scenario's number, or a table row's first cell. */
	id: string;
	kind: 'changed' | 'omitted';
	/** Backticked values the old scenario named that its new text no longer names. */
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

function tableRows(lines: readonly string[]): [string, string][] {
	return lines.flatMap((_, index) => {
		const row = tableRow(lines, index);
		return row === undefined ? [] : [row];
	});
}

// `## N. Title`: a catalogue that numbers its scenarios as headings (farwake, g5), each with its own
// steps that restart at 1. `#### Scenario 1.2: Title` at any level is the same thing with a dotted
// id, under unnumbered group headings (wopr-decryptor); read without it, the catalogue was keyed
// by the steps inside its scenarios, so deleting a whole scenario went unseen (Roger #73376).
const HEADING = /^(#{1,6})[ \t]+(.*)$/;
const NUMBERED_TITLE = /^(?:(\d+)\.|Scenario[ \t]+(\d+(?:\.\d+)*):)[ \t]+(.*)$/;

// `## J1-morning-review (MVP)` or `## J21 — Integrity review` (deeper): one letter and digits, then
// a hyphen or dash. The rest of the title stays in the scenario's text, so a new title is a change.
const JOURNEY_TITLE = /^([a-z]\d+)[ \t]*[-–—][ \t]*(.*)$/i;

interface Section {
	id: string;
	/** Whether a journey heading opened it. */
	journey: boolean;
	level: number;
	parts: string[];
}

/** A heading line's level (its count of `#`), or 0 for a line that is not a heading. */
function headingLevel(line: string): number {
	return HEADING.exec(line)?.[1]?.length ?? 0;
}

function journeySection(title: string, level: number): Section | undefined {
	const match = JOURNEY_TITLE.exec(title);
	if (match === null) return undefined;
	return { id: match[1] ?? '', journey: true, level, parts: [match[2] ?? ''] };
}

function numberedSection(title: string, level: number): Section | undefined {
	const match = NUMBERED_TITLE.exec(title);
	if (match === null) return undefined;
	const id = match[1] ?? match[2] ?? '';
	return { id, journey: false, level, parts: [match[3] ?? ''] };
}

/** The scenario a heading opens: `## 3. Title`, `#### Scenario 1.2: Title` or `## J1-title`. */
function scenarioSection(line: string, level: number): Section | undefined {
	const title = HEADING.exec(line)?.[2] ?? '';
	return journeySection(title, level) ?? numberedSection(title, level);
}

/**
 * What a line does to the open scenario: a scenario heading at its level or above opens the next,
 * any other heading at its level or above (or a `---` rule) closes it, and everything else,
 * deeper headings included, belongs to it.
 */
function nextSection(line: string, open: Section | undefined): 'close' | Section | undefined {
	const level = headingLevel(line);
	if (level === 0) return /^---\s*$/.test(line) ? 'close' : undefined;
	if (open !== undefined && level > open.level) return undefined;
	return scenarioSection(line, level) ?? 'close';
}

/** Each scenario heading's whole section, nested headings included, and the lines outside them. */
function headingSections(text: string): { outside: string[]; sections: Section[] } {
	const outside: string[] = [];
	const sections: Section[] = [];
	let open: Section | undefined;
	for (const [line, fenced] of markFences(text.split(/\r?\n/))) {
		const next = fenced ? undefined : nextSection(line, open);
		if (next === 'close') {
			open = undefined;
		} else if (next !== undefined) {
			open = next;
			sections.push(next);
		} else if (open !== undefined) {
			open.parts.push(line);
		} else if (!fenced) {
			outside.push(line);
		}
	}
	return { outside, sections };
}

function scenarioEntries(text: string): [string, string][] {
	const { outside, sections } = headingSections(text);
	if (sections.length === 0) return [...numberedItems(text), ...tableRows(text.split(/\r?\n/))];
	const entries = sections.map(({ id, parts }): [string, string] => [id, parts.join(' ')]);
	return sections.some(({ journey }) => journey) ? [...entries, ...tableRows(outside)] : entries;
}

/**
 * Scenarios by id, each as its whitespace-collapsed text without the id. A catalogue with scenario
 * headings is keyed by heading, each scenario being its whole section, steps and tables included.
 * One with journey headings may map its other journeys in a table, so rows outside its sections count
 * too. Otherwise a numbered item is keyed by its number, and a table row by its first cell.
 */
export function parseScenarios(text: string): Map<string, string> {
	const scenarios = new Map<string, string>();
	for (const [id, body] of scenarioEntries(text)) {
		if (!scenarios.has(keyOf(id))) scenarios.set(keyOf(id), collapse(body));
	}
	return scenarios;
}

// Inline code spans only: a fence marker (```sh) would otherwise pair with an inline backtick.
const backtickedValues = (text: string): string[] =>
	[...text.replace(/`{3,}\S*/g, ' ').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');

/**
 * The existing scenarios a new catalogue drops or changes. Each is compared with its own earlier
 * text, whitespace collapsed so a rewrap is not a change. A scenario is omitted when its id is
 * gone, and changed when its text under the same id differs in any other way: a same-length
 * rewrite, or a value moved to another scenario, is still a change. Added scenarios are not losses.
 */
export function findScenarioLosses(before: string, after: null | string): ScenarioLoss[] {
	const newScenarios = after === null ? new Map<string, string>() : parseScenarios(after);
	const losses: ScenarioLoss[] = [];
	for (const [id, oldText] of parseScenarios(before)) {
		const newText = newScenarios.get(id);
		if (newText === oldText) continue;
		const lostValues = backtickedValues(oldText).filter(
			(value) => newText === undefined || !newText.includes(`\`${value}\``),
		);
		losses.push({ id, kind: newText === undefined ? 'omitted' : 'changed', lostValues });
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
