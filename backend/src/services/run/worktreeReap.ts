import { auditSetupNeedsRetention } from 'aidd-shared/metadata/audit-setup';
import { PROVENANCE_PROBE_TIMEOUT_MS } from 'aidd-shared/run-provenance-resolve';

import { webLogger } from '../../logger.ts';
import {
	branchTip,
	KEPT_UNCHECKED,
	linkedWorktree,
	uncommittedWork,
	unmergedTip,
} from './worktreeReapChecks.ts';
import { unpersistedEvidence } from './worktreeReapEvidence.ts';
import { heldInLedger } from './worktreeReapHeld.ts';
import {
	carryOutReap,
	type ReapOutcome,
	type ReapPlan,
	STOPPED_PART_WAY,
} from './worktreeReapRemoval.ts';

export type { ReapOutcome } from './worktreeReapRemoval.ts';

export const KEPT_AUDIT_SETUP = "its audit setup's cleanup is unconfirmed";

interface Target {
	branch: null | string;
	projectPath: string;
	worktreePath: string;
}

/**
 * Whether an audit run's setup still needs its worktree (its cleanup is unconfirmed).
 * @param target - The run's project, worktree and branch.
 * @returns True when the worktree must be kept for the audit setup.
 */
async function auditSetupRetained(target: Target): Promise<boolean> {
	const { branch, projectPath, worktreePath } = target;
	if (!branch?.startsWith('aidd/run-')) return false;
	return auditSetupNeedsRetention(projectPath, branch.slice('aidd/run-'.length), worktreePath);
}

/**
 * Whether the run's tips are all in the project's HEAD: its checkout's HEAD and its branch.
 * @param projectPath - The project's canonical checkout.
 * @param tips - The commits to check; null for a tip that doesn't exist.
 * @param timeoutMs - The deadline for each git check.
 * @returns Null when every tip is merged, else why the worktree is kept.
 */
async function unmergedWork(
	projectPath: string,
	tips: (null | string)[],
	timeoutMs: number,
): Promise<null | string> {
	for (const tip of new Set(tips)) {
		if (tip === null) continue;
		const reason = await unmergedTip(projectPath, tip, timeoutMs);
		if (reason !== null) return reason;
	}
	return null;
}

/**
 * Keeps that need no look at the work: an audit setup still needing its worktree, or a held run.
 * @param target - The run's project, worktree and branch.
 * @returns Why the worktree is kept, or null.
 */
async function retainedForPerson(target: Target): Promise<null | string> {
	if (await auditSetupRetained(target)) return KEPT_AUDIT_SETUP;
	return heldInLedger(target.projectPath, target.worktreePath, target.branch);
}

/**
 * The checks on the work itself: uncommitted changes, unmerged tips and unpersisted evidence.
 * @param target - The run's project, worktree and branch.
 * @param head - The commit its checkout has checked out, when it has one.
 * @param tip - Its branch's commit, when the branch exists.
 * @param timeoutMs - The deadline for each git check.
 * @returns Null when nothing would be lost, else the first reason to keep it.
 */
async function workToKeep(
	target: Target,
	head: null | string,
	tip: null | string,
	timeoutMs: number,
): Promise<null | string> {
	const { projectPath, worktreePath } = target;
	return (
		(await uncommittedWork(worktreePath, timeoutMs)) ??
		(await unmergedWork(projectPath, [head, tip], timeoutMs)) ??
		(await unpersistedEvidence(projectPath, worktreePath))
	);
}

/**
 * Run the checks in order, stopping at the first reason to keep the worktree.
 * @param target - The run's project, worktree and branch.
 * @param timeoutMs - The deadline for each git check.
 * @returns The plan, or the kept outcome.
 */
async function checkTarget(target: Target, timeoutMs: number): Promise<ReapOutcome | ReapPlan> {
	const { branch, projectPath, worktreePath } = target;
	const kept = (reason: string): ReapOutcome => ({ branch, kind: 'kept', reason, worktreePath });
	const retained = await retainedForPerson(target);
	if (retained !== null) return kept(retained);
	const checkout = await linkedWorktree(projectPath, worktreePath, timeoutMs);
	if (checkout.kind === 'kept') return kept(checkout.reason);
	const tip = branch ? await branchTip(projectPath, branch, timeoutMs) : null;
	if (tip === undefined) return kept(KEPT_UNCHECKED);
	const head = checkout.kind === 'linked' ? checkout.head : null;
	const reason = await workToKeep(target, head, tip, timeoutMs);
	if (reason !== null) return kept(reason);
	const linked = checkout.kind === 'linked';
	return { branch, branchTip: tip, head, kind: 'plan', linked, worktreePath };
}

/**
 * Check a dead run's worktree and branch before anything is deleted. The worktree is kept when the
 * run ledger holds it for review, when it is not a linked worktree of the project, has uncommitted
 * changes, has a HEAD or branch whose commits are not in the project's HEAD, or has iteration
 * evidence with no canonical copy, or when any of that can't be checked within the git deadline.
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @param branch - The run's branch, when one was recorded.
 * @param timeoutMs - The deadline for each git check.
 * @returns The plan for {@link carryOutReap}, or the kept outcome.
 */
export async function planReap(
	projectPath: string,
	worktreePath: string,
	branch: null | string,
	timeoutMs = PROVENANCE_PROBE_TIMEOUT_MS,
): Promise<ReapOutcome | ReapPlan> {
	try {
		return await checkTarget({ branch, projectPath, worktreePath }, timeoutMs);
	} catch {
		return { branch, kind: 'kept', reason: KEPT_UNCHECKED, worktreePath };
	}
}

/**
 * Reap a dead run's git worktree and branch from the backend (no CLI involved), for the orphan
 * sweeper and boot reconciliation, when a run's process died without cleaning up its worktree.
 * Only call this for ORPHANED runs: gracefully parked runs (merge conflict, exit 77) keep their
 * worktree on purpose and are never swept. It deletes only what {@link planReap} accounts for
 * (audit-git-destructive-safety-1792505776).
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @param branch - The run's branch, when one was recorded.
 * @returns What was done, for the failed run's record.
 */
export async function reapRunWorktree(
	projectPath: string,
	worktreePath: string,
	branch: null | string,
): Promise<ReapOutcome> {
	const planned = await planReap(projectPath, worktreePath, branch);
	let outcome: ReapOutcome;
	try {
		outcome = planned.kind === 'plan' ? await carryOutReap(projectPath, planned) : planned;
	} catch {
		outcome = { branch, kind: 'partial', reason: STOPPED_PART_WAY, worktreePath };
	}
	if (outcome.kind === 'removed') {
		webLogger.warn({ branch, worktreePath }, 'Reaped orphaned run worktree');
	} else {
		webLogger.warn(
			{ branch, outcome: outcome.kind, reason: outcome.reason, worktreePath },
			'Kept orphaned run work',
		);
	}
	return outcome;
}

/**
 * The sentence a failed run's error message gains when the reaper kept anything.
 * @param outcome - What the reaper did.
 * @returns The sentence, with a leading space; empty when everything was removed.
 */
export function keptWorktreeNote(outcome: ReapOutcome): string {
	if (outcome.kind === 'removed') return '';
	const on = outcome.branch ? ` on branch ${outcome.branch}` : '';
	if (outcome.kind === 'kept') {
		return ` Kept its worktree at ${outcome.worktreePath}${on}, because ${outcome.reason}; nothing was deleted.`;
	}
	return ` Kept branch ${outcome.branch ?? '(none)'} of its worktree at ${outcome.worktreePath}: ${outcome.reason}.`;
}
