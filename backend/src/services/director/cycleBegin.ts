import type { RunInitiator } from 'aidd-shared/metadata/active-runs';

import { mkdir } from 'node:fs/promises';

import type { DbCommands } from '../../db/commands.ts';
import type { RunService } from '../runService.ts';

import { webLogger } from '../../logger.ts';
import { createCycleId } from './helpers.ts';

export type BegunCycle =
	{ cycleId: string; directorCwd: string; kind: 'started' } | { kind: 'busy' };

/**
 * Insert a cycle's running row, or report that another cycle holds the fleet.
 *
 * A director cycle is fleet-wide and read-only with respect to project trees: it builds its
 * prompt from the fleet summary and context artifacts, not from any one project's files. It
 * therefore runs in a neutral, controlled cwd (data/director), independent of project
 * availability and foreign project git/encoding state.
 *
 * The row is inserted through the atomic idle gate rather than a plain insert, so the scheduled
 * occurrence, the Run Cycle button, and the chat tool cannot each pass their own check and stack
 * two cycles over one fleet. That running row is also the only liveness signal that survives a
 * restart, which is why no in-memory stage map is consulted here.
 * @param deps The commands, the run service and the cycle directory.
 * @param deps.commands The database commands that hold the idle gate.
 * @param deps.directorCwd The neutral directory the cycle runs in.
 * @param deps.runService The run service, for the cycle's aidd provenance.
 * @param scheduledTaskExecutionId The occurrence claiming the cycle, or null.
 * @param initiator Who started the cycle.
 * @returns The started cycle, or busy.
 */
export async function beginCycle(
	deps: { commands: DbCommands; directorCwd: string; runService: RunService },
	scheduledTaskExecutionId: null | string,
	initiator: RunInitiator,
): Promise<BegunCycle> {
	const cycleId = createCycleId();
	const { directorCwd } = deps;
	await mkdir(directorCwd, { recursive: true });
	const aiddProvenance = await deps.runService.resolveRunProvenance();
	const result = await deps.commands.startDirectorCycleIfIdle({
		values: {
			...aiddProvenance,
			id: cycleId,
			initiator,
			scheduledTaskExecutionId,
			startedAt: Date.now(),
			status: 'running',
		},
	});
	if (result.kind === 'busy') {
		webLogger.info(
			{ cycleId: result.runningCycleId, scheduledTaskExecutionId },
			'Director cycle start refused; another cycle is already running',
		);
		return { kind: 'busy' };
	}
	return { cycleId, directorCwd, kind: 'started' };
}
