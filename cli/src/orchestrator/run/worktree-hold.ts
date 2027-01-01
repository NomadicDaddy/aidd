// Finalizing a `--hold` run that kept its work. It never merges back: a run with commits beyond its
// base locks its worktree first, then copies its evidence, and publishes its metadata under the held
// rule together with the pin {branch, head, base, guarded} `aidd land` lands. A run with nothing beyond its
// base has nothing to hold. Any precondition it can't meet keeps the worktree as `withheld`, never
// `held`, and never falls through to a merge.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import type { WorktreeFinalization } from './worktree-evidence.ts';

import { gitSuccess } from './git-exec.ts';
import { publishHeldRun } from './held-publish.ts';
import {
	copyEvidence,
	type HoldInput,
	holdRefusal,
	publishedOutcome,
	readHoldState,
	releaseHold,
	runIdOfBranch,
	withhold,
	withholdFailedEvidence,
} from './hold-finalize.ts';
import { copiedIterations } from './iteration-evidence.ts';
import {
	detectWorktreeMetadataConflicts,
	writeBackWorktreeMetadata,
} from './worktree-metadata-session.ts';
import { holdLockReason, removeRunWorktree } from './worktree-removal.ts';

/** Finalize a `--hold` run that kept its work (success, flailing or a question to a person). */
export async function finalizeHeldWorktree(input: HoldInput): Promise<WorktreeFinalization> {
	const state = await readHoldState(input.worktree);
	if ('unreadable' in state) return withhold(input, state.unreadable, true);
	if (state.commits === 0) return finalizeNothingToHold(input, state.dirty);
	const refused = await holdRefusal(input, state.head, input.guarded);
	return refused ?? holdBranch(input, state.head);
}

// No commits beyond base: nothing to hold. Its metadata goes back and its worktree is removed,
// unless it left source changes it never committed, which are kept for a person.
async function finalizeNothingToHold(
	input: HoldInput,
	dirty: boolean,
): Promise<WorktreeFinalization> {
	if (dirty) return withhold(input, 'the run left uncommitted source changes', false);
	const evidence = await copyEvidence(input);
	if ('failed' in evidence) return withholdFailedEvidence(input, evidence.failed, false);
	const written = await writeBack(input);
	if ('metadataConflict' in written)
		return withhold(input, 'a metadata conflict', false, { ...evidence, ...written });
	// Clean here (a dirty checkout was withheld above), so teardown keeps nothing; it still reports
	// whether the checkout went.
	const teardown = await removeRunWorktree(input.projectDir, input.worktree);
	console.log(
		`[worktree] hold: no commits beyond base, nothing to hold; applied ${written.metadataApplied} metadata file(s).`,
	);
	return { ...evidence, mergeStatus: 'noop', metadataApplied: written.metadataApplied, teardown };
}

async function writeBack(
	input: HoldInput,
): Promise<{ metadataApplied: number } | { metadataConflict: string[] }> {
	const { projectDir, session, worktree } = input;
	const early = await detectWorktreeMetadataConflicts(projectDir, worktree.dir, session);
	if (early.length > 0) return { metadataConflict: early };
	const result = await writeBackWorktreeMetadata(projectDir, worktree.dir, session);
	return 'conflicted' in result
		? { metadataConflict: result.conflicted }
		: { metadataApplied: result.applied.length };
}

// Lock first, so nothing removes the worktree from here on; then evidence, then the held write-back.
async function holdBranch(input: HoldInput, head: string): Promise<WorktreeFinalization> {
	const { projectDir, worktree } = input;
	const pin: HeldRunPin = {
		base: worktree.baseSha,
		branch: worktree.branch,
		dir: worktree.dir,
		guarded: [...input.guarded],
		head,
		runId: runIdOfBranch(worktree.branch),
		...(worktree.holdSession === undefined ? {} : { session: worktree.holdSession }),
		...(worktree.target === undefined ? {} : { target: worktree.target }),
	};
	const reason = holdLockReason(pin.runId, pin.branch);
	if (!(await gitSuccess(projectDir, ['worktree', 'lock', '--reason', reason, worktree.dir])))
		return withhold(input, 'git worktree lock failed', true);
	const evidence = await copyEvidence(input);
	if ('failed' in evidence) {
		await releaseHold(input);
		return withholdFailedEvidence(input, evidence.failed, true);
	}
	// Recorded after the copy, so a later step can tell that clearing these files loses nothing.
	pin.iterations = await copiedIterations(worktree.dir);
	const { seam, session } = input;
	const worktreeDir = worktree.dir;
	const published = await publishHeldRun({ pin, projectDir, seam, session, worktreeDir });
	return publishedOutcome(input, pin, published, evidence);
}
