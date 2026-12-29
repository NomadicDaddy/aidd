// What a fold may do to its owner's spec. The new text replaces the whole old one, so every
// criterion and paragraph of the old spec has to be in it, or be named as replaced on purpose.
import { type Criterion, specParts, type SpecParts } from './spec-parts.ts';
import { RecordRefusal } from './types.ts';

/** What `--replaces` names: a criterion's old number, the text around the criteria, or all of it. */
export type FoldReplacement = 'all' | 'text' | number;

export interface FoldedSpec {
	/** A sentence for the owner's fold note, or null when nothing was replaced. */
	note: null | string;
	/** How many criteria are kept, replaced and added. */
	summary: string;
}

interface Comparison {
	added: number;
	/** The old criteria whose text is not in the new spec. */
	lost: Criterion[];
	/** The old paragraphs that are not in the new spec; for an unnumbered owner, its whole text. */
	lostText: string[];
	old: SpecParts;
}

/** The text without its spaces and line breaks, so only the wording counts. */
const wording = (text: string): string => text.replaceAll(/\s+/gu, '');

/** Whether the whole of `part` stands in `text`, however either is wrapped, on word boundaries. */
function standsIn(part: string, text: string): boolean {
	const chars = [...wording(part)].map((char) => char.replace(/[$()*+./?[\\\]^{|}]/u, '\\$&'));
	const word = '[\\p{L}\\p{N}]';
	const body = chars.join('\\s*');
	return new RegExp(`(?<!${word}(?=${word}))${body}(?!(?<=${word})${word})`, 'u').test(text);
}

/** The old text around the criteria that is lost; an unnumbered owner counts as one text. */
function lostText(before: string, old: SpecParts, after: string, next: SpecParts): string[] {
	if (old.criteria.length === 0) {
		const whole = before.trim();
		return whole === '' || standsIn(whole, after) ? [] : [whole];
	}
	const kept = new Set(
		[...next.paragraphs, ...next.criteria.map(({ text }) => text)].map(wording),
	);
	return old.paragraphs.filter((text) => !kept.has(wording(text)));
}

function compare(before: string, after: string): Comparison {
	const old = specParts(before);
	const next = specParts(after);
	const oldCriteria = new Set(old.criteria.map(({ text }) => wording(text)));
	const nextCriteria = new Set(next.criteria.map(({ text }) => wording(text)));
	return {
		added: next.criteria.filter(({ text }) => !oldCriteria.has(wording(text))).length,
		lost: old.criteria.filter(({ text }) => !nextCriteria.has(wording(text))),
		lostText: lostText(before, old, after, next),
		old,
	};
}

/** The first words of a part, enough to find it by. */
function firstWords(text: string): string {
	const words = text.split(/\s+/u);
	return words.length > 12 ? `${words.slice(0, 12).join(' ')} …` : words.join(' ');
}

/** How many lost criteria have this number; a spec may start its numbering again. */
function lostWith(found: Comparison, number: number): number {
	return found.lost.filter((criterion) => criterion.number === number).length;
}

/** Why a `--replaces <number>` is wrong, or null when it names lost criteria only. */
function numberProblem(found: Comparison, number: number, given: number): null | string {
	const lost = lostWith(found, number);
	if (given <= lost) return null;
	if (!found.old.criteria.some((criterion) => criterion.number === number)) {
		return `--replaces ${number}: the owner has no criterion ${number}`;
	}
	return lost === 0
		? `--replaces ${number}: the text of criterion ${number} is still in the new spec`
		: `--replaces ${number} is given ${given} times, but only ${lost} with that number is changed or dropped`;
}

/** What is wrong with the `--replaces` values themselves. */
function replacementProblems(found: Comparison, replaces: FoldReplacement[]): string[] {
	if (replaces.includes('all')) {
		if (replaces.length > 1) return ['--replaces all already covers every other --replaces'];
		return found.lost.length + found.lostText.length > 0
			? []
			: ['--replaces all: the whole old text is still in the new spec'];
	}
	const problems: string[] = [];
	for (const value of new Set(replaces)) {
		if (typeof value === 'number') {
			const given = replaces.filter((other) => other === value).length;
			const problem = numberProblem(found, value, given);
			if (problem !== null) problems.push(problem);
		} else if (found.old.criteria.length === 0) {
			problems.push(
				'--replaces text: the owner has no numbered criteria; use --replaces all',
			);
		} else if (found.lostText.length === 0) {
			problems.push('--replaces text: the text around the criteria is still in the new spec');
		}
	}
	return problems;
}

/** The lost parts nobody named, one line each. */
function unnamedLosses(found: Comparison, replaces: FoldReplacement[]): string[] {
	if (replaces.includes('all')) return [];
	const criteria = found.lost.filter(
		({ number }) =>
			replaces.filter((value) => value === number).length < lostWith(found, number),
	);
	const text = found.old.criteria.length > 0 && replaces.includes('text') ? [] : found.lostText;
	return [
		...criteria.map(({ number, text: words }) => `${number}. ${firstWords(words)}`),
		...text.map((words) => `text: ${firstWords(words)}`),
	];
}

/** How to name what is dropped on purpose, for the kinds of loss there are. */
function advice(found: Comparison): string {
	if (found.old.criteria.length === 0) {
		return 'The owner has no numbered criteria, so its text is compared as a whole. Add it, or replace it on purpose with --replaces all.';
	}
	const numbers = found.lost.map(({ number }) => number);
	const shared =
		new Set(numbers).size < numbers.length
			? ' Give a number that several of them share once for each.'
			: '';
	return `Add them unchanged, or name each one you change or drop on purpose: --replaces <number> for a criterion, --replaces text for the text around the criteria.${shared}`;
}

function requireKept(owner: string, found: Comparison, replaces: FoldReplacement[]): void {
	const problems = replacementProblems(found, replaces);
	const losses = unnamedLosses(found, replaces);
	if (losses.length > 0) {
		problems.push(
			`--spec-file takes the whole new text of ${owner}'s spec, not only what is new. Missing from it, or worded differently:`,
			...losses.map((line) => `  ${line}`),
			advice(found),
		);
	}
	if (problems.length > 0) throw new RecordRefusal(problems.join('\n'));
}

function replacedNote(replaces: FoldReplacement[]): null | string {
	if (replaces.length === 0) return null;
	if (replaces.includes('all')) return 'The whole earlier spec was replaced (--replaces all).';
	const numbers = replaces.filter((value) => typeof value === 'number').sort((a, b) => a - b);
	const noun = numbers.length === 1 ? 'criterion' : 'criteria';
	const parts = [
		...(numbers.length > 0 ? [`${noun} ${numbers.join(', ')}`] : []),
		...(replaces.includes('text') ? ['text around the criteria'] : []),
	];
	return `Changed or dropped on purpose, by the earlier numbering: ${parts.join(' and ')}.`;
}

function countLine({ added, lost, lostText, old }: Comparison): string {
	if (old.criteria.length === 0) {
		const state = lostText.length === 0 ? 'kept' : 'replaced';
		return `criteria: the old spec had none, its text is ${state}; ${added} added`;
	}
	const kept = old.criteria.length - lost.length;
	const reworded = lost.length > 0 && added > 0 ? ' (a reworded one is in both)' : '';
	return `criteria: ${kept} kept, ${lost.length} replaced, ${added} added${reworded}`;
}

/**
 * Compare the owner's old spec with the text that replaces it, and refuse when a criterion or a
 * paragraph is lost without being named, or a name in `replaces` fits nothing that is lost.
 * @param owner The owner's directory, for the refusal.
 * @param before The owner's spec as it is.
 * @param after The whole new spec.
 * @param replaces What the caller changes or drops on purpose.
 * @returns The counts and the note's sentence.
 */
export function checkFoldedSpec(
	owner: string,
	before: string,
	after: string,
	replaces: FoldReplacement[],
): FoldedSpec {
	const found = compare(before, after);
	requireKept(owner, found, replaces);
	return { note: replacedNote(replaces), summary: countLine(found) };
}
