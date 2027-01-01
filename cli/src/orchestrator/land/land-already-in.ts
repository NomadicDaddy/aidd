// A hold whose commits are all in the branch it was meant for, because a later run built on them or a
// person merged them. Nothing is left to land, so it is only recorded and cleaned up, and no branch
// but the run's own changes. Which branch that is comes from the hold, or from a person who names
// it when the hold is older than that field: never from what happens to be checked out.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';
import type { LandReport } from 'aidd-shared/runs/land-report';

import { appendLanding } from 'aidd-shared/runs/held-runs';
import { branchCommit, isAncestor } from 'aidd-shared/runs/land-git';

import { finishCleanup, worktreeBlock } from './land-cleanup.ts';
import { refuse, refuseAs } from './land-lease.ts';
import {
	applyFlags,
	branchMoved,
	type Destination,
	type LandingBlock,
	landingCommits,
	openSessionBlock,
} from './land-preconditions.ts';

// A run's branch is no home for work: this hold's goes when it closes, another's can be dropped later.
const RUN_BRANCH = /^refs\/heads\/aidd\/run-/i;

/** The branch a person named for a hold that records none, with what stands against it. */
async function readNamed(
	projectDir: string,
	pin: HeldRunPin,
	ref: string,
): Promise<Destination | LandingBlock> {
	if (pin.target !== undefined && pin.target !== ref)
		return { line: `the hold was meant for ${pin.target}, not ${ref}` };
	if (RUN_BRANCH.test(ref))
		return { line: `${ref} is a run's own branch, so the work isn't kept there; name another` };
	const tip = await branchCommit(projectDir, ref);
	if (tip === undefined) return { line: `${ref} is not the exact name of a branch` };
	const isIn = await isAncestor(projectDir, pin.head, tip);
	return isIn === true
		? { ref, tip }
		: { line: `${ref} at ${tip} does not contain the held head, so the hold stays` };
}

/** The branch the hold was meant for and its tip when it contains the held head, undefined when the
 * hold still has to land, or why it can't be closed in the branch a person named. */
export async function findHome(
	projectDir: string,
	pin: HeldRunPin,
	named: string | undefined,
): Promise<Destination | LandingBlock | undefined> {
	if (named !== undefined) return readNamed(projectDir, pin, named);
	const ref = pin.target;
	if (ref === undefined || RUN_BRANCH.test(ref)) return undefined;
	const tip = await branchCommit(projectDir, ref);
	if (tip === undefined) return undefined;
	return (await isAncestor(projectDir, pin.head, tip)) ? { ref, tip } : undefined;
}

// Why the hold stays, or undefined when closing it loses nothing.
async function closeBlock(
	projectDir: string,
	pin: HeldRunPin,
	home: Destination,
): Promise<LandReport | undefined> {
	const open = await openSessionBlock(pin);
	if (open !== undefined) return refuseAs('session-open', open);
	const moved = await branchMoved(projectDir, pin);
	if (moved !== undefined) {
		const branch = `refs/heads/${pin.branch}`;
		const missing = (await landingCommits(projectDir, home.tip, branch)).map((c) => `  ${c}`);
		return refuseAs(
			'work-moved',
			moved,
			`its commits that are not in ${home.ref}:`,
			...missing,
		);
	}
	const kept = await worktreeBlock(projectDir, pin);
	return kept === undefined ? undefined : refuse(`the held worktree ${pin.dir} stays: ${kept}`);
}

/** The check's report for a hold that is already in the branch it was meant for. */
export async function checkAlreadyIn(
	projectDir: string,
	pin: HeldRunPin,
	home: Destination | LandingBlock,
): Promise<LandReport> {
	if ('line' in home) return refuseAs(home.refusal, home.line);
	const found = `nothing is left to land: ${home.ref} at ${home.tip} already contains the held head`;
	const block = await closeBlock(projectDir, pin, home);
	if (block !== undefined) return { ...block, lines: [found, ...block.lines] };
	const named = pin.target === undefined ? ` --already-in ${home.ref}` : '';
	const flags = `${applyFlags(pin.head, home.ref, home.tip)}${named}`;
	return { lines: [found, `close the hold with: ${flags}`], ok: true };
}

/** Record the hold as already in its branch and clean it up. The branch is read once more after the
 * slower checks, right before the record that lets the run's own branch go. */
export async function closeAlreadyIn(
	projectDir: string,
	pin: HeldRunPin,
	home: Destination | LandingBlock,
	checked: Destination,
): Promise<LandReport> {
	if ('line' in home) return refuseAs(home.refusal, home.line, 'nothing changed');
	const block = await closeBlock(projectDir, pin, home);
	if (block !== undefined) return { ...block, lines: [...block.lines, 'nothing changed'] };
	const { ref, tip } = home;
	const isChecked = ref === checked.ref && tip === checked.tip;
	if (!isChecked || (await branchCommit(projectDir, ref)) !== tip) {
		const now = `the hold is already in ${ref} at ${tip}, not the checked ${checked.ref}=${checked.tip}`;
		return refuseAs('project-moved', `${now}; run the check again`, 'nothing changed');
	}
	const { head, runId } = pin;
	const at = new Date().toISOString();
	await appendLanding(projectDir, {
		alreadyIn: true,
		at,
		head,
		pin,
		previousTip: tip,
		ref,
		runId,
	});
	return {
		lines: [
			`closed held run ${runId}: ${head} was already in ${ref} at ${tip}, which stays as it is`,
			...(await finishCleanup(projectDir, pin)),
			completeHint(head),
		],
		ok: true,
	};
}

/** What a person does once the work is in the project. */
export function completeHint(head: string): string {
	return `next: if their criteria still hold as written, complete its records with: --complete --head ${head}`;
}
