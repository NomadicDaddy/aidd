/**
 * The deleting half of the orphan reaper (audit-git-destructive-safety-1792505776): it removes only
 * what the checks in worktreeReap.ts planned, re-checks what could have changed since, and leaves
 * git's own refusals in force. Every git call has a deadline; one that overruns is killed and the
 * outcome says cleanup stopped part way. Nothing falls back to deleting files directly, and nothing
 * here touches another worktree's registration.
 */
import { gitExecutable } from 'aidd-shared/lib/executables';
import { buildProjectCommandEnv } from 'aidd-shared/subprocess-env';

import { branchCheckedOut, KEPT_UNCHECKED, linkedWorktree } from './worktreeReapChecks.ts';

/**
 * What the reaper did with a dead run's worktree and branch. `partial`: cleanup started and did not
 * finish, its reason saying what is left.
 */
export type ReapOutcome =
	| { branch: null | string; kind: 'kept' | 'partial'; reason: string; worktreePath: string }
	| { kind: 'removed' };

/** What the checks found safe to delete: the checkout at `head`, and the branch at `branchTip`. */
export interface ReapPlan {
	branch: null | string;
	branchTip: null | string;
	/** The commit the linked checkout had checked out; null when it is not linked. */
	head: null | string;
	kind: 'plan';
	linked: boolean;
	worktreePath: string;
}

export const KEPT_CHANGED = 'its checkout changed after it was checked';
export const KEPT_BRANCH_MOVED =
	'its worktree was removed, but git would not delete the branch at the commit that was checked';
export const KEPT_BRANCH_IN_USE =
	'its worktree was removed, but another worktree has the branch checked out';
export const STOPPED_PART_WAY = 'cleanup stopped with an error part way, so check both';

/** Part of the checkout may be gone; said after git's message when it didn't refuse up front. */
export const PART_MAY_BE_DELETED = 'part of it may already be deleted, so check both';

/** What `git worktree remove` says when it refuses before deleting anything (builtin/worktree.c). */
const REFUSALS = [
	/cannot remove a locked working tree/,
	/contains modified or untracked files, use --force to delete it/,
	/validation failed, cannot remove working tree/,
	/is a main working tree/,
];

/**
 * Whether git's message is one it gives before it deletes anything.
 * @param stderr - What git wrote to stderr.
 * @returns True for a refusal before deletion.
 */
export function refusedBeforeDeleting(stderr: string): boolean {
	return REFUSALS.some((refusal) => refusal.test(stderr));
}

/** How long one removal step may take: longer than a check, since it deletes the checkout. */
export const REMOVAL_TIMEOUT_MS = 60_000;

/** A git command's exit code, or null when it overran its deadline and was killed. */
interface GitResult {
	code: null | number;
	stderr: string;
}

async function git(cwd: string, args: string[], timeoutMs: number): Promise<GitResult> {
	const proc = Bun.spawn([gitExecutable(), '-C', cwd, ...args], {
		// English messages, so a refusal can be told from a failure part way through deleting.
		env: { ...buildProjectCommandEnv(), LANG: 'C', LC_ALL: 'C' },
		stderr: 'pipe',
		stdout: 'ignore',
		windowsHide: true,
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const overrun = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), timeoutMs);
	});
	const finished = Promise.all([new Response(proc.stderr).text(), proc.exited]);
	const result = await Promise.race([finished, overrun]);
	clearTimeout(timer);
	if (result === null) {
		proc.kill();
		return { code: null, stderr: '' };
	}
	return { code: result[1], stderr: result[0] };
}

function outcome(plan: ReapPlan, kind: 'kept' | 'partial', reason: string): ReapOutcome {
	return { branch: plan.branch, kind, reason, worktreePath: plan.worktreePath };
}

function partial(plan: ReapPlan, reason: string): ReapOutcome {
	return outcome(plan, 'partial', reason);
}

/**
 * Whether the checkout is still linked at the HEAD that was checked.
 * @param projectPath - The project's canonical checkout.
 * @param plan - From planReap.
 * @param timeoutMs - The probe's deadline.
 * @returns Null when it is, else why it is kept.
 */
async function checkoutChanged(
	projectPath: string,
	plan: ReapPlan,
	timeoutMs: number,
): Promise<null | string> {
	const now = await linkedWorktree(projectPath, plan.worktreePath, timeoutMs);
	if (now.kind === 'kept') return now.reason;
	return now.kind === 'linked' && now.head === plan.head ? null : KEPT_CHANGED;
}

/**
 * Remove the run's checkout, still linked at the HEAD that was checked, without --force, so git
 * refuses one with changes. A registration whose folder is already gone is removed by the same
 * command, and only that one.
 * @param projectPath - The project's canonical checkout.
 * @param plan - From planReap.
 * @param timeoutMs - The deadline for each step.
 * @returns Null when it is gone, else the outcome that stops the cleanup.
 */
async function removeCheckout(
	projectPath: string,
	plan: ReapPlan,
	timeoutMs: number,
): Promise<null | ReapOutcome> {
	if (!plan.linked) return null;
	const changed = await checkoutChanged(projectPath, plan, timeoutMs);
	if (changed !== null) return outcome(plan, 'kept', changed);
	const removed = await git(projectPath, ['worktree', 'remove', plan.worktreePath], timeoutMs);
	if (removed.code === null) return partial(plan, STOPPED_PART_WAY);
	if (removed.code === 0) return null;
	return removalFailed(projectPath, plan, removed.stderr, timeoutMs);
}

/**
 * What git said when `worktree remove` exited non-zero: a refusal only when its message is one git
 * gives before it deletes anything and the checkout is still linked at the checked HEAD. Anything
 * else may have deleted part of the checkout or its registration, so it is partial.
 * @param projectPath - The project's canonical checkout.
 * @param plan - From planReap.
 * @param stderr - Everything git wrote to stderr.
 * @param timeoutMs - The probe's deadline.
 * @returns Kept for a refusal, else partial, either way carrying git's message.
 */
async function removalFailed(
	projectPath: string,
	plan: ReapPlan,
	stderr: string,
	timeoutMs: number,
): Promise<ReapOutcome> {
	const said = stderr.trim().replace(/\s+/g, ' ').slice(0, 400);
	const intact =
		refusedBeforeDeleting(stderr) &&
		(await checkoutChanged(projectPath, plan, timeoutMs)) === null;
	if (intact) return outcome(plan, 'kept', `git refused to remove it (${said})`);
	return partial(
		plan,
		`git stopped while removing it (${said || 'no message'}); ${PART_MAY_BE_DELETED}`,
	);
}

/**
 * Delete the run's branch at the commit that was checked, unless a worktree has it checked out.
 * @param projectPath - The project's canonical checkout.
 * @param plan - From planReap.
 * @param timeoutMs - The deadline for each step.
 * @returns Null when it is gone or there was none, else the partial outcome.
 */
async function deleteBranch(
	projectPath: string,
	plan: ReapPlan,
	timeoutMs: number,
): Promise<null | ReapOutcome> {
	const { branch, branchTip } = plan;
	if (!branch || !branchTip) return null;
	const inUse = await branchCheckedOut(projectPath, branch, timeoutMs);
	if (inUse === undefined)
		return partial(plan, `its worktree was removed, but ${KEPT_UNCHECKED}`);
	if (inUse) return partial(plan, KEPT_BRANCH_IN_USE);
	const deleted = await git(
		projectPath,
		['update-ref', '-d', `refs/heads/${branch}`, branchTip],
		timeoutMs,
	);
	if (deleted.code === null) return partial(plan, STOPPED_PART_WAY);
	return deleted.code === 0 ? null : partial(plan, KEPT_BRANCH_MOVED);
}

/**
 * Delete what the plan found safe: the checkout, re-checked at removal, then the branch.
 * @param projectPath - The project's canonical checkout.
 * @param plan - From planReap.
 * @param timeoutMs - The deadline for each step.
 * @returns Removed; kept, when the checkout changed or git refused it; partial otherwise.
 */
export async function carryOutReap(
	projectPath: string,
	plan: ReapPlan,
	timeoutMs = REMOVAL_TIMEOUT_MS,
): Promise<ReapOutcome> {
	return (
		(await removeCheckout(projectPath, plan, timeoutMs)) ??
		(await deleteBranch(projectPath, plan, timeoutMs)) ?? { kind: 'removed' }
	);
}
