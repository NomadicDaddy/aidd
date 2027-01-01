// Finishing a run that joined a hold. New commits or record changes move the pin to the new tip; a
// run that added nothing leaves it. That holds for a run that stopped to ask a person, too. Anything
// else, a failed or stopped run included, keeps the branch and worktree as the run left them, with the pin still at the last published head, for a
// person. Nothing here unlocks or removes the worktree.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import type { WorktreeFinalization } from './worktree-evidence.ts';

import { gitSuccess } from './git-exec.ts';
import { publishJoinedRun } from './held-publish.ts';
import {
	copyEvidence,
	evidenceFields,
	type HoldInput,
	holdRefusal,
	publishedOutcome,
	readHoldState,
	withhold,
	withholdFailedEvidence,
} from './hold-finalize.ts';
import { leaveHold, ownedPin, withoutOwner } from './hold-owner.ts';
import { copiedIterations } from './iteration-evidence.ts';
import { keepsHeldWork } from './worktree-evidence.ts';

/** Finalize a run that joined the hold `joined`, whatever its exit code. */
export async function finalizeJoinedHold(
	input: HoldInput,
	joined: HeldRunPin,
): Promise<WorktreeFinalization> {
	try {
		if (!keepsHeldWork(input)) return await keepAsLeft(input);
		const pin = await ownedPin(input.projectDir, joined);
		if (pin === undefined)
			return await withhold(input, 'the held pin no longer names this run', true);
		return await addToHold(input, pin);
	} finally {
		await leaveHold(input.projectDir, joined);
	}
}

/** A joined run that threw: keep what it left, its evidence copied when that works. */
export async function rollbackJoinedHold(
	projectDir: string,
	worktree: HoldInput['worktree'],
	joined: HeldRunPin,
): Promise<void> {
	const evidence = await copyEvidence({ projectDir, worktree });
	if ('failed' in evidence) {
		console.warn(
			`[worktree] evidence persistence FAILED during rollback (${evidence.failed}); recover it from ${worktree.dir}.`,
		);
	}
	await leaveHold(projectDir, joined);
}

async function keepAsLeft(input: HoldInput): Promise<WorktreeFinalization> {
	const { exitCode, worktree } = input;
	const evidence = await copyEvidence(input);
	const withheldReason = `the run failed (exit ${exitCode}) after joining the hold; its branch and worktree are kept as it left them`;
	console.warn(`[worktree] ${withheldReason}: ${worktree.branch} at ${worktree.dir}.`);
	return { ...evidenceFields(evidence), mergeStatus: 'withheld', withheldReason };
}

// New commits must build on the held head: a rewritten branch would drop work the hold published.
async function movedRefusal(
	input: HoldInput,
	pin: HeldRunPin,
	head: string,
	guarded: readonly string[],
): Promise<undefined | WorktreeFinalization> {
	if (pin.head === head) return undefined;
	const args = ['merge-base', '--is-ancestor', pin.head, head];
	if (!(await gitSuccess(input.projectDir, args)))
		return withhold(input, `the branch no longer contains the held head ${pin.head}`, true);
	return holdRefusal(input, head, guarded);
}

async function addToHold(input: HoldInput, pin: HeldRunPin): Promise<WorktreeFinalization> {
	const state = await readHoldState(input.worktree);
	if ('unreadable' in state) return withhold(input, state.unreadable, true);
	if (state.dirty) return withhold(input, 'the run left uncommitted source changes', true);
	const guarded = [...new Set([...pin.guarded, ...input.guarded])];
	const refused = await movedRefusal(input, pin, state.head, guarded);
	if (refused !== undefined) return refused;
	const evidence = await copyEvidence(input);
	if ('failed' in evidence) return withholdFailedEvidence(input, evidence.failed, true);
	const iterations = await copiedIterations(input.worktree.dir);
	const next = { ...withoutOwner(pin), guarded, head: state.head, iterations };
	return publishStep(input, next, pin.head, evidence);
}

async function publishStep(
	input: HoldInput,
	pin: HeldRunPin,
	previousHead: string,
	evidence: { evidenceFiles: number },
): Promise<WorktreeFinalization> {
	const { projectDir, seam, session, worktree } = input;
	const published = await publishJoinedRun({
		pin,
		previousHead,
		projectDir,
		seam,
		session,
		worktreeDir: worktree.dir,
	});
	if (published !== 'unchanged') return publishedOutcome(input, pin, published, evidence);
	console.log(`[worktree] nothing new for the hold; ${pin.branch} stays at ${pin.head}.`);
	return { ...evidence, mergeStatus: 'noop' };
}
