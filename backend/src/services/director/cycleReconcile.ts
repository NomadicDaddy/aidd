import type { DirectAiMeta, DirectorCycleStage } from 'aidd-shared';

import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../db/client.ts';
import type { WebRunStatus } from '../../types.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';
import type { AutoLaunchRecovery } from './autoLaunchRecovery.ts';
import type { ActiveCycleState, DirectorConfigProvider, FleetSummary } from './types.ts';

import { directorCycles } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { IN_FLIGHT_RUN_STATUSES } from '../run/types.ts';
import { advanceCycle, type CycleExecutorDeps } from './cycleExecutor.ts';
import { failCycle } from './cycleFailure.ts';
import { findCycleRun, readFleetSummary, toCycleRecord } from './cyclePersistence.ts';

// Context the stale-cycle reconciliation needs from the owning DirectorCycleService.
// Kept structural so the recovery logic lives outside the class without coupling to it.
export interface ReconcileStaleCyclesContext {
	activeStages: Map<string, ActiveCycleState>;
	/** Finishes the auto-launch decisions a restart left open, now and as their claims go stale. */
	autoLaunchRecovery: Pick<AutoLaunchRecovery, 'run'>;
	awaitAndPersistCycle(
		cycleId: string,
		runId: string,
		outputPath: string,
		fleetSummary: FleetSummary,
	): Promise<unknown>;
	db: WebDatabase;
	executorDeps(): CycleExecutorDeps;
	getConfig: DirectorConfigProvider;
	hub: WebSocketHub;
	setCycleStage(
		cycleId: string,
		stage: DirectorCycleStage,
		directAiMeta?: DirectAiMeta | null,
	): void;
}

export async function reconcileStaleCycles(ctx: ReconcileStaleCyclesContext): Promise<void> {
	const staleCycles = await ctx.db
		.select()
		.from(directorCycles)
		.where(eq(directorCycles.status, 'running'));
	let resumed = 0;
	let advanced = 0;
	let orphaned = 0;
	for (const cycle of staleCycles) {
		try {
			const outcome = await reconcileOneCycle(ctx, cycle);
			if (outcome === 'resumed') resumed++;
			else if (outcome === 'advanced') advanced++;
			else orphaned++;
		} catch (err) {
			await failReconciledCycle(ctx, cycle.id, err);
			orphaned++;
		}
	}
	if (resumed > 0) {
		webLogger.info({ count: resumed }, 'Resumed in-flight director cycle(s) after web restart');
	}
	if (advanced > 0) {
		webLogger.info(
			{ count: advanced },
			'Advanced terminal director cycle(s) discovered at web startup',
		);
	}
	if (orphaned > 0) {
		webLogger.warn(
			{ count: orphaned },
			'Failed unrecoverable director cycle(s) at web startup',
		);
	}
	await ctx.autoLaunchRecovery.run();
}

async function failReconciledCycle(
	ctx: ReconcileStaleCyclesContext,
	cycleId: string,
	error: unknown,
): Promise<void> {
	ctx.activeStages.delete(cycleId);
	try {
		await failCycle(ctx.db, ctx.hub, cycleId, error);
	} catch (err) {
		webLogger.error(
			{ cycleId, error: err },
			'Director cycle recovery failure could not be persisted',
		);
	}
}

async function reconcileOneCycle(
	ctx: ReconcileStaleCyclesContext,
	cycle: typeof directorCycles.$inferSelect,
): Promise<'advanced' | 'failed' | 'resumed'> {
	const run = await findCycleRun(ctx.db, cycle.id);
	if (!run) {
		await failReconciledCycle(
			ctx,
			cycle.id,
			new Error('Director cycle has no associated run at web startup'),
		);
		return 'failed';
	}
	const artifacts = toCycleRecord(cycle, ctx.getConfig, ctx.activeStages).artifacts;
	const fleetSummary = await readFleetSummary(artifacts.fleetSummaryPath);
	if (!fleetSummary) {
		await failReconciledCycle(
			ctx,
			cycle.id,
			new Error('Director cycle fleet-summary artifact missing at web startup'),
		);
		return 'failed';
	}
	// A queued run is as much in flight as a running one: it waits for a ceiling slot and is
	// admitted after this pass. Advancing its cycle now would fail the cycle and leave the run to
	// execute with nothing waiting for its result.
	if (IN_FLIGHT_RUN_STATUSES.includes(run.status as WebRunStatus)) {
		ctx.setCycleStage(cycle.id, 'running_backend');
		void ctx
			.awaitAndPersistCycle(cycle.id, run.id, artifacts.outputPath, fleetSummary)
			.catch(async (error: unknown) => {
				await failReconciledCycle(ctx, cycle.id, error);
			});
		return 'resumed';
	}
	await advanceCycle(
		ctx.executorDeps(),
		cycle.id,
		run.status as WebRunStatus,
		artifacts.outputPath,
		fleetSummary,
		{ runId: run.id },
	);
	return 'advanced';
}
