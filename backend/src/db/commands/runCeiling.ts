import { worksInOwnWorktree } from 'aidd-shared/runs/isolation';
import { and, asc, count, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { join } from 'node:path';

import type { WebRunMode } from '../../types.ts';
import type {
	InsertQueuedRunArgs,
	InsertQueuedRunResult,
	LocalTransaction,
	PromoteOldestQueuedRunArgs,
	PromoteOldestQueuedRunResult,
} from './types.ts';

import { effectiveProjectRunCeiling, mayMutateProject } from '../../services/run/launchMutation.ts';
import { NON_TERMINAL_RUN_STATUSES } from '../../services/run/types.ts';
import { pipelineSessions, runs } from '../schema.ts';
import { projectPathMatches } from './projectPaths.ts';

/** A pipeline session in these states owns its project's live checkout. */
const ACTIVE_SESSION_STATUSES = ['queued', 'running', 'stopping'];

/**
 * The active pipeline session in the project, if any. A session runs its shell steps and launches
 * its managed runs in the live checkout, so an unrelated writer admitted beside it interleaves
 * edits and fails the session's write-boundary attribution. Session admission already refuses a
 * project with an active run; this is the reciprocal check (run-admission-queue clause 15).
 */
function activeSessionId(tx: LocalTransaction, projectPath: string): string | undefined {
	return tx
		.select({ id: pipelineSessions.id })
		.from(pipelineSessions)
		.where(
			and(
				projectPathMatches(pipelineSessions.projectPath, projectPath),
				inArray(pipelineSessions.status, ACTIVE_SESSION_STATUSES),
			),
		)
		.limit(1)
		.all()[0]?.id;
}

/**
 * Whether the run belongs to a session that holds its work and has ended. Such a run would add to a
 * branch that is being handed over for review, so it is neither queued nor started.
 */
function heldSessionEnded(tx: LocalTransaction, sessionId: null | string | undefined): boolean {
	if (typeof sessionId !== 'string') return false;
	const ended = tx
		.select({ id: pipelineSessions.id })
		.from(pipelineSessions)
		.where(
			and(
				eq(pipelineSessions.id, sessionId),
				isNotNull(pipelineSessions.hold),
				ne(pipelineSessions.hold, 'open'),
			),
		)
		.all();
	return ended.length > 0;
}

function managedRunningWhere() {
	return and(inArray(runs.status, [...NON_TERMINAL_RUN_STATUSES]), ne(runs.source, 'cli'));
}

function countManagedRunning(tx: LocalTransaction, projectPath?: string): number {
	const rows = tx
		.select({ value: count() })
		.from(runs)
		.where(
			projectPath === undefined
				? managedRunningWhere()
				: and(managedRunningWhere(), projectPathMatches(runs.projectPath, projectPath)),
		)
		.all();
	return rows[0]?.value ?? 0;
}

function commandHasFlag(commandArgsJson: null | string, flag: string): boolean {
	if (!commandArgsJson) return false;
	try {
		const parsed: unknown = JSON.parse(commandArgsJson);
		return Array.isArray(parsed) && parsed.includes(flag);
	} catch {
		return false;
	}
}

/**
 * Inserts a managed launch as queued. Admission, not this insert, is what consumes a ceiling
 * slot: queued rows are never counted by NON_TERMINAL_RUN_STATUSES.
 */
export function insertQueuedRun(
	tx: LocalTransaction,
	args: InsertQueuedRunArgs,
): InsertQueuedRunResult {
	if (heldSessionEnded(tx, args.values.pipelineSessionId)) return { kind: 'session-ended' };
	tx.insert(runs)
		.values({ ...args.values, pid: null, status: 'queued' })
		.run();
	return { kind: 'inserted' };
}

/**
 * Promotes the oldest queued run whose project is under its per-project ceiling, when the
 * global running count (CLI rows excluded) is below maxConcurrentRuns. FIFO is startedAt then id.
 */
export function promoteOldestQueuedRun(
	tx: LocalTransaction,
	args: PromoteOldestQueuedRunArgs,
): PromoteOldestQueuedRunResult {
	if (countManagedRunning(tx) >= args.maxConcurrentRuns) return { kind: 'none' };
	const queued = tx
		.select()
		.from(runs)
		.where(eq(runs.status, 'queued'))
		.orderBy(asc(runs.startedAt), asc(runs.id))
		.all();
	for (const row of queued) {
		if (heldSessionEnded(tx, row.pipelineSessionId)) continue;
		const mode = row.mode as WebRunMode;
		// Isolation is what the child will actually do, which is fixed in its command at queue
		// time, not today's config: a run queued without --worktree and promoted after the
		// setting flips on still runs in the live tree.
		const hold = commandHasFlag(row.commandArgsJson, '--hold');
		const isolated = worksInOwnWorktree({
			hold,
			mode,
			worktree: commandHasFlag(row.commandArgsJson, '--worktree'),
		});
		const mutating = mayMutateProject(mode, {
			directiveReadonly: commandHasFlag(row.commandArgsJson, '--directive-readonly'),
			worktreeHold: hold,
		});
		const projectLimit = effectiveProjectRunCeiling({
			configured: args.maxConcurrentRunsPerProject,
			isolated,
			mutating,
		});
		if (countManagedRunning(tx, row.projectPath) >= projectLimit) continue;
		// Any writer waits while another holds the project's checkout lease, which a standalone CLI
		// run does without counting toward managed capacity. An isolated run waits too: its setup
		// scaffolds into the project's checkout before it moves to its own worktree.
		if (mutating && args.occupiedCheckouts.includes(row.projectPath)) continue;
		// A live-tree writer also waits while another owner's session is active there; the
		// session's own child is how the session makes progress, so it is admitted.
		if (mutating && !isolated) {
			const session = activeSessionId(tx, row.projectPath);
			if (session !== undefined && session !== row.pipelineSessionId) continue;
		}
		// A run that joins a hold was queued with the worktree it joins.
		const worktreePath = isolated
			? (row.worktreePath ?? join(args.dataDir, 'worktrees', row.id))
			: null;
		const worktreeBranch = isolated ? (row.worktreeBranch ?? `aidd/run-${row.id}`) : null;
		const updated = tx
			.update(runs)
			// startedAt moves from queue time to admission: the orphan sweep measures its startup
			// grace from it, and a run that queued past that window was failed before its first
			// heartbeat. Queue order is unaffected because only a promoted row is restamped.
			.set({ startedAt: args.admittedAt, status: 'running', worktreeBranch, worktreePath })
			.where(and(eq(runs.id, row.id), eq(runs.status, 'queued')))
			.returning()
			.all();
		const promoted = updated[0];
		if (!promoted) continue;
		return { kind: 'promoted', row: promoted };
	}
	return { kind: 'none' };
}
