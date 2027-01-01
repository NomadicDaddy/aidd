// What state an interrupted landing left git in, read from four facts and judged against its
// journal. Only three states are known; anything else is refused with the facts printed, never
// rewritten (plan r5 section 2).

import type { LandJournal } from 'aidd-shared/runs/land-journal';

import {
	checkedOutRef,
	commitOf,
	indexMatches,
	workTreeMatchesIndex,
} from 'aidd-shared/runs/land-git';

export interface LandFacts {
	/** Which journal tree the index holds: 'head', 'previous', 'other' or 'unknown'. */
	index: 'head' | 'other' | 'previous' | 'unknown';
	ref: string | undefined;
	tip: string | undefined;
	/** Whether the working tree matches the index; undefined when git couldn't say. */
	workTreeClean: boolean | undefined;
}

export type LandState = 'after-read-tree' | 'after-update-ref' | 'nothing-changed' | 'unknown';

async function indexTree(dir: string, journal: LandJournal): Promise<LandFacts['index']> {
	const previous = await indexMatches(dir, journal.previousTree);
	if (previous === undefined) return 'unknown';
	if (previous) return 'previous';
	const head = await indexMatches(dir, journal.headTree);
	if (head === undefined) return 'unknown';
	return head ? 'head' : 'other';
}

export async function readLandFacts(dir: string, journal: LandJournal): Promise<LandFacts> {
	const ref = await checkedOutRef(dir);
	return {
		index: await indexTree(dir, journal),
		ref,
		tip: ref === undefined ? undefined : await commitOf(dir, ref),
		workTreeClean: await workTreeMatchesIndex(dir),
	};
}

// The known states, by `<tip>/<index>`: which journal commit the ref is at, and which journal tree
// the index holds.
const KNOWN_STATES: Readonly<Record<string, LandState>> = {
	'head/head': 'after-update-ref',
	'previous/head': 'after-read-tree',
	'previous/previous': 'nothing-changed',
};

function tipAt(journal: LandJournal, tip: string | undefined): 'head' | 'other' | 'previous' {
	if (tip === journal.previousTip) return 'previous';
	return tip === journal.head ? 'head' : 'other';
}

// When previousTree equals headTree (only empty commits to land), the index matches both and
// indexTree reports 'previous'. So "after read-tree" reads as "nothing changed", which is harmless:
// both carry on to the same ref-checked update-ref (a fresh read-tree between two equal trees
// changes nothing), so don't turn it into a refusal. After update-ref, the same index is the head
// tree, so it's read as one.
function indexAt(journal: LandJournal, facts: LandFacts): LandFacts['index'] {
	const sameTrees = journal.previousTree === journal.headTree;
	return sameTrees && facts.index === 'previous' && facts.tip === journal.head
		? 'head'
		: facts.index;
}

export function classifyLandState(journal: LandJournal, facts: LandFacts): LandState {
	// Bound to the journal's destination: another ref checked out is refused whatever else matches.
	if (facts.ref !== journal.ref || facts.workTreeClean !== true) return 'unknown';
	return KNOWN_STATES[`${tipAt(journal, facts.tip)}/${indexAt(journal, facts)}`] ?? 'unknown';
}

/** The four facts against the journal, one per line, for a refusal a person sorts out. */
export function describeLandFacts(journal: LandJournal, facts: LandFacts): string[] {
	return [
		`checked-out ref: ${facts.ref ?? 'none (detached or unreadable)'} (journal: ${journal.ref})`,
		`ref tip: ${facts.tip ?? 'unreadable'} (journal: previous ${journal.previousTip}, head ${journal.head})`,
		`index: ${facts.index} (journal trees: previous ${journal.previousTree}, head ${journal.headTree})`,
		`working tree matches index: ${facts.workTreeClean === undefined ? 'unknown' : String(facts.workTreeClean)}`,
	];
}
