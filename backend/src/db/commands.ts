import type { DbCommands, LocalWebDatabase } from './commands/types.ts';

import { persistCycleResult } from './commands/cycles.ts';
import { reconcileDiaryEntries } from './commands/diary.ts';
import { startDirectorCycleIfIdle } from './commands/directorCycles.ts';
import { reconcileInvocationFromRun, reconcileStaleInvocations } from './commands/invocations.ts';
import { startPipelineSessionIfProjectIdle } from './commands/pipelineSessions.ts';
import { purgeProjectRuns, updateProjectPathReferences } from './commands/projectPaths.ts';
import { insertQueuedRun, promoteOldestQueuedRun } from './commands/runCeiling.ts';
import { markRunStale, reconcileDeadRun, terminalizeRun } from './commands/runHeartbeat.ts';
import { releaseRunReservation, setRunPid } from './commands/runReservation.ts';
import {
	claimScheduledTask,
	finishScheduledExecution,
	writeScheduledTask,
} from './commands/scheduledTasks.ts';
import {
	advanceTelemetryCoverage,
	closeTelemetrySession,
	pruneInvocationHistory,
	readResourceUsageSnapshot,
	recoverTelemetryCoverage,
} from './commands/telemetryCoverage.ts';

export type {
	DbCommandMap,
	DbCommandName,
	DbCommands,
	HeartbeatWriteOutcome,
	LocalWebDatabase,
} from './commands/types.ts';

// Build the command facade over a local bun:sqlite drizzle. Used directly by tests/tooling and
// inside the DB worker; the main-thread worker client provides its own postMessage-backed
// implementation of the same DbCommands type.
export function createInProcessCommands(db: LocalWebDatabase): DbCommands {
	return {
		advanceTelemetryCoverage: async (args) =>
			db.transaction((tx) => advanceTelemetryCoverage(tx, args), { behavior: 'immediate' }),
		claimScheduledTask: async (args) =>
			db.transaction((tx) => claimScheduledTask(tx, args), { behavior: 'immediate' }),
		closeTelemetrySession: async () =>
			db.transaction((tx) => closeTelemetrySession(tx), { behavior: 'immediate' }),
		finishScheduledExecution: async (args) =>
			db.transaction((tx) => finishScheduledExecution(tx, args), { behavior: 'immediate' }),
		insertQueuedRun: async (args) =>
			db.transaction((tx) => insertQueuedRun(tx, args), { behavior: 'immediate' }),
		markRunStale: async (args) =>
			db.transaction((tx) => markRunStale(tx, args), { behavior: 'immediate' }),
		persistCycleResult: async (args) => db.transaction((tx) => persistCycleResult(tx, args)),
		promoteOldestQueuedRun: async (args) =>
			db.transaction((tx) => promoteOldestQueuedRun(tx, args), { behavior: 'immediate' }),
		pruneInvocationHistory: async (args) =>
			db.transaction((tx) => pruneInvocationHistory(tx, args), { behavior: 'immediate' }),
		purgeProjectRuns: async (args) =>
			db.transaction((tx) => purgeProjectRuns(tx, args), { behavior: 'immediate' }),
		// A deferred transaction: one read snapshot of the rows and the boundary together.
		readResourceUsageSnapshot: async (args) =>
			db.transaction((tx) => readResourceUsageSnapshot(tx, args)),
		reconcileDeadRun: async (args) =>
			db.transaction((tx) => reconcileDeadRun(tx, args), { behavior: 'immediate' }),
		reconcileDiaryEntries: async (args) =>
			db.transaction((tx) => reconcileDiaryEntries(tx, args), { behavior: 'immediate' }),
		reconcileInvocationFromRun: async (args) =>
			db.transaction((tx) => reconcileInvocationFromRun(tx, args), { behavior: 'immediate' }),
		reconcileStaleInvocations: async (args) =>
			db.transaction((tx) => reconcileStaleInvocations(tx, args), { behavior: 'immediate' }),
		recoverTelemetryCoverage: async (args) =>
			db.transaction((tx) => recoverTelemetryCoverage(tx, args), { behavior: 'immediate' }),
		releaseRunReservation: async (args) =>
			db.transaction((tx) => releaseRunReservation(tx, args), { behavior: 'immediate' }),
		setRunPid: async (args) =>
			db.transaction((tx) => setRunPid(tx, args), { behavior: 'immediate' }),
		startDirectorCycleIfIdle: async (args) =>
			db.transaction((tx) => startDirectorCycleIfIdle(tx, args), { behavior: 'immediate' }),
		startPipelineSessionIfProjectIdle: async (args) =>
			db.transaction((tx) => startPipelineSessionIfProjectIdle(tx, args), {
				behavior: 'immediate',
			}),
		terminalizeRun: async (args) =>
			db.transaction((tx) => terminalizeRun(tx, args), { behavior: 'immediate' }),
		updateProjectPathReferences: async (args) =>
			db.transaction((tx) => updateProjectPathReferences(tx, args), {
				behavior: 'immediate',
			}),
		writeScheduledTask: async (args) =>
			db.transaction((tx) => writeScheduledTask(tx, args), { behavior: 'immediate' }),
	};
}
