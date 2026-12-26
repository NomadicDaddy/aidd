// CLI-entrypoint wiring for worktree-isolated runs: create the throwaway checkout, seed its
// gitignored `.aidd` from the canonical store, build the orchestrator deps that route
// finalization and the run ledger, and roll back (evidence-first) on a thrown failure.
// Extracted from app.ts so the entrypoint stays a thin sequence of phases.

import type { AiddStore } from 'aidd-shared/metadata/store';
import type { RunPlan, WorktreePlan } from 'aidd-shared/plan/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { worksInOwnWorktree } from 'aidd-shared/runs/isolation';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { MergeConflictResolver } from './merge-resolver.ts';
import type { MergeCheck } from './staged-reference-landing.ts';
import type { OrchestratorDeps } from './types.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';
import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { type RetakeCheckout, retakeCheckoutFor } from '../../checkout-lease.ts';
import { prepareAuditDependencies } from './audit-dependencies.ts';
import { auditIntegritySummary, finalizeAuditWorktree } from './audit-worktree.ts';
import { type HoldRequest, holdRequested, joinRequested, withHold } from './hold-request.ts';
import { persistRunEvidence } from './iteration-evidence.ts';
import { finalizeJoinedHold, rollbackJoinedHold } from './joined-hold.ts';
import { withKeptPointers } from './kept-pointers.ts';
import { finalizeRunWorktree, keepDiscardedMetadata, keepsRunWork } from './worktree-evidence.ts';
import { finalizeHeldWorktree } from './worktree-hold.ts';
import { createRunWorktree } from './worktree-manager.ts';
import { keptMetadataSentence } from './worktree-metadata-keep.ts';
import { seedWorktreeMetadata } from './worktree-metadata-session.ts';
import { removeRunWorktree } from './worktree-removal.ts';

export interface WorktreeRunContext {
	session: WorktreeMetadataSession;
}

function warnForLiveAudit(plan: RunPlan): boolean {
	if (plan.mode !== 'audit' || !plan.audit?.liveTree) return false;
	console.warn(
		'[audit-live-tree] Worktree isolation explicitly disabled; the audit agent can write the live checkout.',
	);
	return true;
}

function needsWorktree(plan: RunPlan, requested: boolean, hold: boolean): boolean {
	return (
		plan.mode === 'audit' || worksInOwnWorktree({ hold, mode: plan.mode, worktree: requested })
	);
}

function handleMissingHead(plan: RunPlan, launcherManaged: boolean): null {
	if (plan.mode === 'audit') {
		throw new Error(
			'Audit isolation requires a committed Git HEAD; refusing to run against the live tree. Use --audit-live-tree only to explicitly accept that exposure.',
		);
	}
	if (launcherManaged) {
		throw new Error(
			'--worktree was requested by the launcher, which counted this run as isolated, but the project no longer has a committed HEAD of its own; refusing to run against the live tree.',
		);
	}
	console.warn(
		'[worktree] --worktree requested but the project has no committed HEAD; running against the live tree.',
	);
	return null;
}

/** A held run with no committed HEAD has no branch to hold: it refuses rather than run live. */
function holdOrFallBack(plan: RunPlan, launcherManaged: boolean, hold: boolean): null {
	if (hold)
		throw new Error(
			'--hold needs a committed Git HEAD to branch from; refusing to run against the live tree.',
		);
	return handleMissingHead(plan, launcherManaged);
}

function worktreeBase(webDataDir: string | undefined): { baseDir?: string } {
	return webDataDir ? { baseDir: join(webDataDir, 'worktrees') } : {};
}

/** The worktree request a run's arguments make: isolation, and whether and how to hold its work. */
export function worktreeRequest(args: {
	worktree?: boolean;
	worktreeHold?: boolean;
	worktreeHoldRun?: string;
	worktreeHoldSession?: string;
}): { requested: boolean } & HoldRequest {
	return {
		hold: args.worktreeHold === true,
		holdRunId: args.worktreeHoldRun,
		holdSession: args.worktreeHoldSession,
		requested: args.worktree === true,
	};
}

/** Set up coding or held isolation when requested, or audit isolation by default. On success
 * `worktree` is populated (so `runRepoDir(plan)` resolves to the checkout) and the seeded metadata
 * session is returned. Other modes skip it. A run that joins a hold works in that hold's worktree
 * rather than a new one, and fails when it can't join. Coding can fall back with a warning when
 * there is no committed HEAD; audits fail closed unless --audit-live-tree was explicitly set.
 * A launcher-managed run never falls back: the launcher queued it with --worktree only after
 * finding a HEAD, and admission counted it as isolated from that flag, so a HEAD gone by the time
 * the child starts must fail the run rather than put a second mutating run in the live tree.
 *
 * Seeding matters: `.aidd/` is gitignored in every supported profile, so the fresh checkout
 * contains NO project metadata. An unseeded worktree store lists zero features and the run ends
 * `no_work` (silent success) regardless of eligible work. Seeding failures throw to the caller,
 * whose rollback path preserves evidence and removes the worktree. */
export async function prepareWorktreeRun(
	input: {
		/** Launched by the web panel or another launcher that counted this run as isolated. */
		launcherManaged: boolean;
		plan: RunPlan;
		requested: boolean;
		runId: string;
		webDataDir?: string;
	} & HoldRequest,
): Promise<null | WorktreeRunContext> {
	const { launcherManaged, plan, requested, runId, webDataDir } = input;
	const hold = holdRequested(plan, input.hold);
	if (warnForLiveAudit(plan) || !needsWorktree(plan, requested, hold)) return null;
	const joined = await joinRequested(plan, runId, input);
	if (joined !== undefined) return { session: joined };
	if (plan.mode === 'audit') plan.runStartedAtMs ??= Date.now();
	const worktree = await createRunWorktree(plan.projectDir, runId, worktreeBase(webDataDir));
	if (worktree === null) return holdOrFallBack(plan, launcherManaged, hold);
	plan.worktree = withHold(worktree, hold, input.holdSession);
	console.log(`[worktree] run isolated in ${worktree.dir} on branch ${worktree.branch}`);
	const session = await seedWorktreeMetadata(plan.projectDir, worktree.dir);
	console.log(
		`[worktree] seeded ${session.seededFiles} metadata file(s) into the worktree store`,
	);
	await prepareAuditDependencies(plan, runId);
	return { session };
}

/** Orchestrator deps for a worktree run: coding merge-back/park and metadata write-back, or
 * audit discard-only cleanup, run INSIDE the terminal writeRunSummary via this hook —
 * before the ledger append and the run's heartbeat — so a parked merge surfaces as a
 * non-success exit code everywhere instead of the pre-merge success. The ledger goes to the
 * canonical store. Audit iteration evidence is already canonical; coding evidence is copied
 * before its worktree's gitignored `.aidd` is removed. */
export function worktreeOrchestratorDeps(
	plan: RunPlan,
	context: WorktreeRunContext,
	canonicalStore: AiddStore,
	resolveConflict: MergeConflictResolver,
	retakeCheckout?: RetakeCheckout,
): Pick<OrchestratorDeps, 'finalizeWorktree' | 'ledgerStore'> {
	const worktree = plan.worktree;
	if (!worktree) throw new Error('worktreeOrchestratorDeps requires plan.worktree');
	return {
		finalizeWorktree: (
			exitCode: number,
			mergeCheck?: MergeCheck,
			guarded?: readonly string[],
			records?: readonly string[],
		) =>
			plan.mode === 'audit'
				? finalizeAuditWorktree(plan.projectDir, worktree)
				: finalizeCodingWorktree({
						exitCode,
						guarded: guarded ?? [],
						mergeCheck,
						projectDir: plan.projectDir,
						records: records ?? [],
						resolveConflict,
						retakeCheckout,
						session: context.session,
						store: canonicalStore,
						worktree,
					}),
		ledgerStore: canonicalStore,
	};
}

/** An audit keeps the project's checkout lease for its whole run; a coding run gave it up after
 * setup and takes it again for its canonical writes, merge-back included. */
async function finalizeCodingWorktree(input: {
	exitCode: number;
	guarded: readonly string[];
	mergeCheck: MergeCheck | undefined;
	projectDir: string;
	records: readonly string[];
	resolveConflict: MergeConflictResolver;
	retakeCheckout: RetakeCheckout | undefined;
	session: WorktreeMetadataSession;
	store: AiddStore;
	worktree: WorktreePlan;
}): Promise<WorktreeFinalization> {
	const { guarded, retakeCheckout, store, ...finalization } = input;
	const lease = await retakeCheckoutFor(retakeCheckout, input.worktree.dir);
	if (!lease.held) {
		return {
			checkoutUnheld: true,
			evidenceFiles: 0,
			mergeStatus: 'withheld',
			overrideExitCode: orchestratorExitCodes.mergeConflictParked,
		};
	}
	try {
		const { joined } = input.worktree;
		if (joined) return await finalizeJoinedHold({ ...finalization, guarded }, joined);
		// A requested hold never reaches merge-back; a run that kept no work is discarded as ever.
		if (input.worktree.hold && keepsRunWork(input.exitCode))
			return await finalizeHeldWorktree({ ...finalization, guarded });
		// Still under the lease: point the run's open records at any work its teardown kept.
		return await withKeptPointers(
			store,
			input.projectDir,
			await finalizeRunWorktree(finalization),
		);
	} finally {
		await lease.release?.();
	}
}

/** Rollback for a thrown run failure that never reached merge-back: preserve coding iteration
 * evidence and `.aidd` edits, or keep audit evidence already written canonically, then discard the
 * worktree instead of leaking a branch + checkout. Without `context` setup threw before the agent
 * started, so there are no edits to keep.
 *
 * Covers THROWN errors only. A hard process death (unhandled rejection / uncaught exception)
 * never reaches this path: its evidence is lost with the checkout (accepted — the crash
 * finalizer still writes a canonical failed ledger line) and the web orphan sweeper reaps the
 * leftover worktree. See the crash-finalizer comment in app.ts. */
export async function rollbackWorktreeRun(
	plan: RunPlan,
	retakeCheckout?: RetakeCheckout,
	context?: null | WorktreeRunContext,
): Promise<void> {
	const worktree = plan.worktree;
	if (!worktree) return;
	if (worktree.setupCleanupIncomplete) {
		console.warn(
			`[audit-setup] Child cleanup unconfirmed; checkout retained at ${worktree.dir}`,
		);
		return;
	}
	if (plan.mode === 'audit') {
		await rollbackAuditWorktree(plan.projectDir, worktree);
		return;
	}
	await rollbackCodingWorktree(plan.projectDir, worktree, retakeCheckout, context?.session);
}

type RunWorktree = NonNullable<RunPlan['worktree']>;

/** An audit's evidence is already canonical: finalize the worktree and report its integrity. */
async function rollbackAuditWorktree(projectDir: string, worktree: RunWorktree): Promise<void> {
	const result = await finalizeAuditWorktree(projectDir, worktree);
	if (!result.auditIntegrity) return;
	console.warn(
		auditIntegritySummary('Audit rollback', result.overrideExitCode!, result.auditIntegrity),
	);
}

/** A coding run's iteration evidence and `.aidd` edits are copied before its worktree is removed. */
async function rollbackCodingWorktree(
	projectDir: string,
	worktree: RunWorktree,
	retakeCheckout: RetakeCheckout | undefined,
	session: undefined | WorktreeMetadataSession,
): Promise<void> {
	// Evidence lands in the project's checkout; without the lease the worktree is kept instead.
	const lease = await retakeCheckoutFor(retakeCheckout, worktree.dir);
	if (!lease.held) return;
	if (worktree.joined) await rollbackJoinedHold(projectDir, worktree, worktree.joined);
	else await discardCodingWorktree(projectDir, worktree, session);
	await lease.release?.();
}

async function discardCodingWorktree(
	projectDir: string,
	worktree: RunWorktree,
	session: undefined | WorktreeMetadataSession,
): Promise<void> {
	try {
		await persistRunEvidence(projectDir, worktree.dir);
	} catch (err) {
		// The worktree holds the only copy of the run's logs: when persisting them fails,
		// preserve the checkout instead of discarding it.
		console.warn(
			`[worktree] evidence persistence FAILED during rollback (${err instanceof Error ? err.message : String(err)}); ` +
				`preserving worktree ${worktree.dir} — recover its .aidd/iterations manually.`,
		);
		return;
	}
	// A checkout that finalization already removed has nothing left to copy.
	if (session !== undefined && existsSync(worktree.dir)) {
		const kept = await keepDiscardedMetadata(projectDir, worktree, session);
		if (kept.metadataKeepFailed) return;
		if (kept.keptMetadata)
			console.warn(`[worktree] ${keptMetadataSentence(kept.keptMetadata)}`);
	}
	await removeRunWorktree(projectDir, worktree);
}
