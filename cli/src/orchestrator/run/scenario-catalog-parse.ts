// Pure parsing for scenario-catalog-guard: read a testing-scenarios.md catalogue, and find the
// existing scenarios a new version drops or changes.
// A change to how catalogues are keyed runs `bun run check:scenario-catalogs` over the fleet first.

import { markFences } from './markdown-fences.ts';
import { tableRows } from './markdown-tables.ts';

export interface ScenarioLoss {
	/** The scenario's number, or a table row's first cell. */
	id: string;
	kind: 'changed' | 'omitted';
	/** Backticked values the old scenario named that its new text no longer names. */
	lostValues: string[];
}

/** One scenario as a catalogue holds it: its lines run from `start` up to, not including, `end`. */
export interface ScenarioEntry {
	end: number;
	id: string;
	start: number;
	/** Its text without the id, whitespace collapsed. */
	text: string;
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** A scenario id as the guard compares it: whitespace collapsed, lower case. */
export const keyOf = (id: string): string => collapse(id).toLowerCase();

// `N. text`, then any indented continuation lines.
const NUMBERED_ITEM = /^(\d+)\.[ \t]+(.*(?:\r?\n[ \t]+\S.*)*)/gm;

const entry = (id: string, text: string, start: number, end: number): ScenarioEntry => ({
	end,
	id: keyOf(id),
	start,
	text: collapse(text),
});

const lineCount = (text: string): number => text.split('\n').length;

function numberedItems(text: string): ScenarioEntry[] {
	return [...text.matchAll(NUMBERED_ITEM)].map((match) => {
		const start = lineCount(text.slice(0, match.index)) - 1;
		return entry(match[1] ?? '', match[2] ?? '', start, start + lineCount(match[0]));
	});
}

const rowEntries = (lines: readonly string[]): ScenarioEntry[] =>
	tableRows(lines).map(([id, rest, line]) => entry(id, rest, line, line + 1));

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
	start: number;
}

/** A heading line's level (its count of `#`), or 0 for a line that is not a heading. */
function headingLevel(line: string): number {
	return HEADING.exec(line)?.[1]?.length ?? 0;
}

function journeySection(title: string, level: number): Omit<Section, 'start'> | undefined {
	const match = JOURNEY_TITLE.exec(title);
	if (match === null) return undefined;
	return { id: match[1] ?? '', journey: true, level, parts: [match[2] ?? ''] };
}

function numberedSection(title: string, level: number): Omit<Section, 'start'> | undefined {
	const match = NUMBERED_TITLE.exec(title);
	if (match === null) return undefined;
	const id = match[1] ?? match[2] ?? '';
	return { id, journey: false, level, parts: [match[3] ?? ''] };
}

/** The scenario a heading opens: `## 3. Title`, `#### Scenario 1.2: Title` or `## J1-title`. */
function scenarioSection(line: string, level: number): Omit<Section, 'start'> | undefined {
	const title = HEADING.exec(line)?.[2] ?? '';
	return journeySection(title, level) ?? numberedSection(title, level);
}

/**
 * What a line does to the open scenario: a scenario heading at its level or above opens the next,
 * any other heading at its level or above (or a `---` rule) closes it, and everything else,
 * deeper headings included, belongs to it.
 */
function nextSection(
	line: string,
	fenced: boolean,
	open: Section | undefined,
): 'close' | Omit<Section, 'start'> | undefined {
	if (fenced) return undefined;
	const level = headingLevel(line);
	if (level === 0) return /^---\s*$/.test(line) ? 'close' : undefined;
	if (open !== undefined && level > open.level) return undefined;
	return scenarioSection(line, level) ?? 'close';
}

/**
 * Each scenario heading's whole section, nested headings included, and the lines outside them. A
 * line that is not outside leaves an empty one there, so rows it parted never look adjacent.
 */
function headingSections(text: string): { outside: string[]; sections: Section[] } {
	const outside: string[] = [];
	const sections: Section[] = [];
	let open: Section | undefined;
	for (const [index, [line, fenced]] of markFences(text.split(/\r?\n/)).entries()) {
		const next = nextSection(line, fenced, open);
		if (next !== undefined) {
			outside.push('');
			open = next === 'close' ? undefined : { ...next, start: index };
			if (open !== undefined) sections.push(open);
		} else if (open !== undefined) {
			outside.push('');
			open.parts.push(line);
		} else {
			outside.push(fenced ? '' : line);
		}
	}
	return { outside, sections };
}

/** Every scenario in the catalogue, a repeated id included; `parseScenarios` says what counts. */
export function scenarioEntries(text: string): ScenarioEntry[] {
	const { outside, sections } = headingSections(text);
	if (sections.length === 0) return [...numberedItems(text), ...rowEntries(text.split(/\r?\n/))];
	// A section has one part for its title and one for each line after it.
	const entries = sections.map(({ id, parts, start }) =>
		entry(id, parts.join(' '), start, start + parts.length),
	);
	if (!sections.some(({ journey }) => journey)) return entries;
	return [...entries, ...rowEntries(outside).filter(({ id }) => JOURNEY_TITLE.test(id))];
}

/**
 * Scenarios by id, each as its whitespace-collapsed text without the id. A catalogue with scenario
 * headings is keyed by heading, each scenario being its whole section, steps and tables included.
 * One with journey headings may map its other journeys in a table, so a row outside its sections
 * whose first cell is a journey (`J4-capacity-review`) counts too. Otherwise a numbered item is
 * keyed by its number, and a table row by its first cell.
 */
export function parseScenarios(text: string): Map<string, string> {
	const scenarios = new Map<string, string>();
	for (const { id, text: body } of scenarioEntries(text)) {
		if (!scenarios.has(id)) scenarios.set(id, body);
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
