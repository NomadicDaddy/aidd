import { scenarioEntries, type ScenarioEntry } from './scenario-catalog-parse.ts';

// Puts single scenarios of an earlier testing-scenarios.md back into the version a run wrote, so
// one undocumented change doesn't cost the run its new scenarios. Whenever the two versions can't
// be matched safely there is no merge, and scenario-catalog-guard puts the whole catalogue back.

interface Version {
	entries: ScenarioEntry[];
	lines: string[];
}

interface Edit {
	at: number;
	insert: string[];
	remove: number;
}

function read(text: string): Version {
	const entries = scenarioEntries(text).sort((a, b) => a.start - b.start);
	return { entries, lines: text.split('\n') };
}

const withId = (version: Version, id: string): ScenarioEntry[] =>
	version.entries.filter((entry) => entry.id === id);

/** A scenario whose text now stands under another number: the run renumbered the catalogue. */
function wasRenumbered(before: Version, after: Version, lost: ReadonlySet<string>): boolean {
	const standsElsewhere = (entry: ScenarioEntry, other: Version): boolean =>
		lost.has(entry.id) &&
		entry.text !== '' &&
		other.entries.some(({ id, text }) => id !== entry.id && text === entry.text);
	return (
		before.entries.some((entry) => standsElsewhere(entry, after)) ||
		after.entries.some((entry) => standsElsewhere(entry, before))
	);
}

const onlyBlank = (lines: readonly string[], from: number, to: number): boolean =>
	lines.slice(from, to).every((line) => line.trim() === '');

/** The scenario right before (-1) or after (1) another, when only blank lines part the two. */
function adjacent(before: Version, index: number, step: -1 | 1): ScenarioEntry | undefined {
	const upper = before.entries[Math.min(index, index + step)];
	const lower = before.entries[Math.max(index, index + step)];
	if (upper === undefined || lower === undefined) return undefined;
	if (!onlyBlank(before.lines, upper.end, lower.start)) return undefined;
	return step === -1 ? upper : lower;
}

/**
 * The nearest scenario before (-1) or after (1) a dropped one that the run kept. Text between two
 * scenarios, such as a group heading, ends the search, so nothing lands in another group. So does a
 * neighbour whose id stands there twice.
 */
function keptNeighbour(
	before: Version,
	after: Version,
	index: number,
	step: -1 | 1,
): ScenarioEntry | undefined {
	let i = index;
	let neighbour = adjacent(before, i, step);
	while (neighbour !== undefined) {
		const [kept, repeated] = withId(after, neighbour.id);
		if (repeated !== undefined) return undefined;
		if (kept !== undefined) return kept;
		i += step;
		neighbour = adjacent(before, i, step);
	}
	return undefined;
}

/** Puts a dropped scenario back beside its kept neighbour, with the blank lines between the two. */
function insertion(
	before: Version,
	after: Version,
	own: ScenarioEntry,
	index: number,
): Edit | undefined {
	const earlier = keptNeighbour(before, after, index, -1);
	if (earlier !== undefined) {
		const from = adjacent(before, index, -1)?.end ?? own.start;
		return { at: earlier.end, insert: before.lines.slice(from, own.end), remove: 0 };
	}
	const later = keptNeighbour(before, after, index, 1);
	if (later === undefined) return undefined;
	const to = adjacent(before, index, 1)?.start ?? own.end;
	return { at: later.start, insert: before.lines.slice(own.start, to), remove: 0 };
}

function replacement(before: Version, old: ScenarioEntry, changed: ScenarioEntry): Edit {
	return {
		at: changed.start,
		insert: before.lines.slice(old.start, old.end),
		remove: changed.end - changed.start,
	};
}

function planEdits(before: Version, after: Version, lost: ReadonlySet<string>): Edit[] | undefined {
	const edits: Edit[] = [];
	for (const [index, old] of before.entries.entries()) {
		if (!lost.has(old.id)) continue;
		const [changed, repeated] = withId(after, old.id);
		if (repeated !== undefined || withId(before, old.id).length > 1) return undefined;
		const edit =
			changed === undefined
				? insertion(before, after, old, index)
				: replacement(before, old, changed);
		if (edit === undefined) return undefined;
		edits.push(edit);
	}
	return edits;
}

function applyEdits(lines: readonly string[], edits: readonly Edit[]): string {
	const ending = lines.some((line) => line.endsWith('\r')) ? '\r' : '';
	const result: string[] = [];
	let next = 0;
	// A stable sort: scenarios going back to the same place keep their old order.
	for (const { at, insert, remove } of [...edits].sort((a, b) => a.at - b.at)) {
		result.push(...lines.slice(next, at));
		result.push(...insert.map((line) => line.replace(/\r$/, '') + ending));
		next = Math.max(next, at) + remove;
	}
	return [...result, ...lines.slice(next)].join('\n');
}

const listed = (entries: readonly ScenarioEntry[]): string =>
	JSON.stringify(entries.map(({ id, text }) => [id, text]));

/**
 * The run's catalogue with only the lost scenarios put back as they were, or undefined when that
 * can't be done safely: a number used twice, a renumbered catalogue, no neighbour to stand beside,
 * or a result that doesn't read back as the lost scenarios plus everything else the run wrote.
 * @param before The catalogue before the iteration.
 * @param after The catalogue the run left.
 * @param lost The ids of the scenarios to put back.
 * @returns The merged catalogue, or undefined.
 */
export function putScenariosBack(
	before: string,
	after: string,
	lost: ReadonlySet<string>,
): string | undefined {
	const old = read(before);
	const now = read(after);
	if (wasRenumbered(old, now, lost)) return undefined;
	const edits = planEdits(old, now, lost);
	if (edits === undefined) return undefined;
	const merged = applyEdits(now.lines, edits);
	const { entries } = read(merged);
	const isLost = ({ id }: ScenarioEntry): boolean => lost.has(id);
	const kept = (all: readonly ScenarioEntry[]): string =>
		listed(all.filter((entry) => !isLost(entry)));
	const putBack = (all: readonly ScenarioEntry[]): string =>
		listed(all.filter(isLost).sort((a, b) => a.id.localeCompare(b.id)));
	const reads = kept(entries) === kept(now.entries) && putBack(entries) === putBack(old.entries);
	return reads ? merged : undefined;
}
