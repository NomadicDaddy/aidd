// How kept work is described to a person: in the run's summary and console, its ledger line, and
// the next run's launch context. Recovery runs only in a fresh detached checkout of the run's own
// parent commit, so the steps can't be mistaken for restoring over the project's current branch.

import type { FoundKeptWork, KeptChange, KeptCommit, KeptKind, KeptWork } from './kept-work.ts';

function changeText(change: KeptChange): string {
	return change.from === undefined
		? `${change.status} ${change.path}`
		: `${change.status} ${change.from} -> ${change.path}`;
}

/** Every path the kept work changed, staged or on disk, once each. */
export function keptPaths(kept: KeptWork): string[] {
	const all = [...kept.files.staged, ...kept.files.working].map(changeText);
	return [...new Set(all)];
}

/** The steps that bring kept work back as staged changes plus the unstaged rest, in a scratch
 * checkout of the run's parent. `<scratch-dir>` is the one value a person supplies. */
export function recoverySteps(kept: Pick<KeptWork, 'commit' | 'index' | 'parent'>): string[] {
	return [
		`git worktree add --detach <scratch-dir> ${kept.parent}`,
		`git -C <scratch-dir> diff --binary ${kept.parent} ${kept.index} | git -C <scratch-dir> apply --index`,
		`git -C <scratch-dir> diff --binary ${kept.index} ${kept.commit} | git -C <scratch-dir> apply`,
	];
}

/** What a keep saved: a pair with no changed paths holds only the commits its branch held. */
export function keptKindOf(kept: KeptWork): KeptKind {
	return keptPaths(kept).length === 0 ? 'commits' : 'uncommitted work';
}

/** One sentence for the run's summary and console. */
export function keptSentence(kept: KeptWork): string {
	const count = keptPaths(kept).length;
	if (count === 0)
		return (
			`kept the run's commits on ${kept.ref}, since the branch the run started from does not hold them ` +
			`(run head ${kept.parent.slice(0, 10)}): inspect with \`git log ${kept.ref}^1\`; ` +
			`to take them up, \`git branch <name> ${kept.ref}^1\``
		);
	return (
		`kept ${count} uncommitted change(s) on ${kept.ref} (run parent ${kept.parent.slice(0, 10)}): ` +
		`inspect with \`git show --stat ${kept.ref}\`; to recover, run in a scratch checkout ` +
		`\`${recoverySteps(kept).join('` then `')}\``
	);
}

type Verified = Extract<FoundKeptWork, { kind: 'verified' }>;
type Unverified = Extract<FoundKeptWork, { kind: 'unverified' }>;

function recoveryFor(found: KeptCommit, ref: string): string[] {
	return recoverySteps({ commit: ref, index: `${ref}^2`, parent: found.parent });
}

/** One line for a kept ref that is not this iteration's record's. */
function keptLine(ref: string, found: KeptCommit): string {
	const { keptAt, records, runId } = found.trailers;
	const named = records.length === 0 ? 'no records' : records.map((id) => `\`${id}\``).join(', ');
	return `- \`${ref}\`: run ${runId}, ${named}, kept ${keptAt || 'at an unknown time'}`;
}

/**
 * The launch-context note for work earlier runs' teardowns kept: in full for refs naming the
 * record this iteration works on, one line for every other verified ref, and a mention of each
 * ref that failed verification, which is never offered as prior work. Undefined when there are none.
 */
export function keptWorkNote(
	found: readonly FoundKeptWork[],
	selectedId: string | undefined,
): string | undefined {
	if (found.length === 0) return undefined;
	const verified = found.filter((item): item is Verified => item.kind === 'verified');
	const mine = verified.filter(
		(item) => selectedId !== undefined && item.commit.trailers.records.includes(selectedId),
	);
	const others = verified.filter((item) => !mine.includes(item));
	const unverified = found.filter((item): item is Unverified => item.kind === 'unverified');
	const parts = [
		'**Work kept by earlier runs.** A run that ended with uncommitted source, or with commits the branch it started from did not hold, had it kept on a ref before its worktree was removed.',
	];
	for (const { commit, ref } of mine) {
		const steps = recoveryFor(commit, ref)
			.map((step) => `\`${step}\``)
			.join(', then ');
		parts.push(
			[
				`\`${ref}\` holds work an earlier run (${commit.trailers.runId}) left on your record \`${selectedId}\`.`,
				`Review it before rebuilding from scratch: \`git show --stat ${ref}\`.`,
				`To bring it back as staged changes plus the unstaged rest, in a scratch checkout: ${steps}.`,
				"Say in the record's notes whether you took this work up.",
			].join(' '),
		);
	}
	if (others.length > 0)
		parts.push(
			[
				'Other kept work in this project, for reference only:',
				...others.map(({ commit, ref }) => keptLine(ref, commit)),
			].join('\n'),
		);
	if (unverified.length > 0)
		parts.push(
			`Not offered as prior work, because they failed verification: ${unverified.map(({ reason, ref }) => `\`${ref}\` (${reason})`).join('; ')}.`,
		);
	return parts.join('\n\n');
}
