import type { MilestonePlan } from 'aidd-shared/metadata/roadmap-milestones';

import { orderedMilestoneNames } from 'aidd-shared/metadata/roadmap';
import {
	MilestoneOperationError,
	planMilestoneCreate,
	planMilestoneDelete,
	planMilestoneReassign,
	planMilestoneUpdate,
} from 'aidd-shared/metadata/roadmap-milestones';
import { join } from 'node:path';

import type {
	MilestoneCreateInputDto,
	MilestoneDeleteInputDto,
	MilestoneUpdateInputDto,
	ProjectMilestonePlanDto,
	ProjectMilestonesViewDto,
} from '../../types/project/milestones.ts';
import type { HasActiveRuns, MilestoneContext, MilestoneState } from './milestoneState.ts';

import { recordDataMovement } from '../dataMovementTrace.ts';
import { HttpError } from '../errors.ts';
import { guardedState, loadState } from './milestoneState.ts';
import { buildMilestonesView, reordersExistingMilestones } from './milestonesView.ts';

type MilestoneOperation = 'create' | 'delete' | 'merge' | 'reassign' | 'update';

// Milestone names travel in the URL path, so reject the separators before they reach the planner.
function assertMilestoneParam(name: string): string {
	if (name.length === 0 || name.includes('/') || name.includes('\\')) {
		throw new HttpError('Invalid milestone name', 400);
	}
	return name;
}

const OPERATION_ERROR_STATUS: Record<string, number> = {
	duplicate_name: 400,
	invalid_name: 400,
	invalid_position: 400,
	invalid_selection: 400,
	last_milestone: 409,
	unknown_milestone: 404,
	unknown_target: 400,
};

function toHttpError(error: unknown): unknown {
	if (!(error instanceof MilestoneOperationError)) return error;
	return new HttpError(error.message, OPERATION_ERROR_STATUS[error.code] ?? 400);
}

export function plan<P extends MilestonePlan>(
	state: MilestoneState,
	build: (state: MilestoneState) => P,
): P {
	try {
		return build(state);
	} catch (err) {
		throw toHttpError(err);
	}
}

// Applies a plan, or previews it. Both paths return the same payload so the confirm dialog renders
// the preview and the apply is the identical request with dryRun cleared — there is no second code
// path that could disagree with what the operator approved.
async function settle(
	state: MilestoneState,
	milestonePlan: MilestonePlan,
	operation: MilestoneOperation,
	options: { dryRun: boolean; hasActiveRuns: HasActiveRuns },
): Promise<ProjectMilestonePlanDto> {
	if (!options.dryRun) {
		await assertQuiescent(state, milestonePlan, options.hasActiveRuns);
		await writePlan(state, milestonePlan, operation);
	}
	return planResult(state, milestonePlan, !options.dryRun);
}

/**
 * Write the planned roadmap and trace it; the caller has made every check the operation needs.
 * @param state The state the plan was made from.
 * @param milestonePlan The plan to write.
 * @param operation The operation, for the data-movement trace.
 */
export async function writePlan(
	state: MilestoneState,
	milestonePlan: MilestonePlan,
	operation: MilestoneOperation,
): Promise<void> {
	await state.store.writeRoadmap(milestonePlan.roadmap);
	recordDataMovement({
		category: 'metadata',
		operation: `milestone.${operation}`,
		status: 'success',
		summary: {
			moves: milestonePlan.moves.length,
		},
		target: join(state.store.metadataDir, 'roadmap.json'),
	});
}

/**
 * The preview-or-apply payload: the same shape either way, with `applied` the only difference.
 * @param state The state the plan was made from.
 * @param milestonePlan The plan.
 * @param applied Whether it was written.
 * @returns The payload the dialog renders.
 */
export function planResult(
	state: MilestoneState,
	milestonePlan: MilestonePlan,
	applied: boolean,
): ProjectMilestonePlanDto {
	const view: ProjectMilestonesViewDto = buildMilestonesView(
		milestonePlan.roadmap,
		state.features,
		state.appVersion,
	);
	return {
		applied,
		moves: milestonePlan.moves,
		view,
		violations: milestonePlan.violations,
		warnings: milestonePlan.warnings,
	};
}

// A run in flight has already been handed the active milestone's feature list. Moving features or
// resequencing existing milestones under it would change what the gate admits mid-run, so those
// operations wait; description edits and appended milestones do not touch either and go through.
// Nothing here rewrites feature.json: aidd never backfills shippedVersion (Roger #39117).
async function assertQuiescent(
	state: MilestoneState,
	milestonePlan: MilestonePlan,
	hasActiveRuns: HasActiveRuns,
): Promise<void> {
	const disruptive =
		milestonePlan.moves.length > 0 ||
		reordersExistingMilestones(
			orderedMilestoneNames(state.roadmap),
			orderedMilestoneNames(milestonePlan.roadmap),
		);
	if (!disruptive) return;
	if (await hasActiveRuns(state.store.projectDir)) {
		throw new HttpError(
			'Project has active runs — milestone changes that move features or rewrite feature files are blocked',
			409,
		);
	}
}

export async function getMilestones(
	ctx: MilestoneContext,
	projectId: string,
): Promise<ProjectMilestonesViewDto> {
	const state = await loadState(await ctx.storeForProject(projectId));
	return buildMilestonesView(state.roadmap, state.features, state.appVersion);
}

export async function createMilestone(
	ctx: MilestoneContext,
	projectId: string,
	input: MilestoneCreateInputDto,
	hasActiveRuns: HasActiveRuns,
): Promise<ProjectMilestonePlanDto> {
	return guardedState(ctx, projectId, async (state) => {
		const built = plan(state, (current) =>
			planMilestoneCreate(current.roadmap, current.features, input.name, {
				...(input.description === undefined ? {} : { description: input.description }),
				...(input.position === undefined ? {} : { position: input.position }),
			}),
		);
		return settle(state, built, 'create', { dryRun: input.dryRun === true, hasActiveRuns });
	});
}

export async function updateMilestone(
	ctx: MilestoneContext,
	projectId: string,
	milestone: string,
	input: MilestoneUpdateInputDto,
	hasActiveRuns: HasActiveRuns,
): Promise<ProjectMilestonePlanDto> {
	const name = assertMilestoneParam(milestone);
	return guardedState(ctx, projectId, async (state) => {
		const built = plan(state, (current) =>
			planMilestoneUpdate(current.roadmap, current.features, name, {
				...(input.description === undefined ? {} : { description: input.description }),
				...(input.name === undefined ? {} : { name: input.name }),
				...(input.position === undefined ? {} : { position: input.position }),
			}),
		);
		return settle(state, built, 'update', { dryRun: input.dryRun === true, hasActiveRuns });
	});
}

export async function deleteMilestone(
	ctx: MilestoneContext,
	projectId: string,
	milestone: string,
	input: MilestoneDeleteInputDto,
	hasActiveRuns: HasActiveRuns,
): Promise<ProjectMilestonePlanDto> {
	const name = assertMilestoneParam(milestone);
	return guardedState(ctx, projectId, async (state) => {
		const built = plan(state, (current) =>
			planMilestoneDelete(current.roadmap, current.features, name, {
				...(input.targetMilestone === undefined
					? {}
					: { targetMilestone: input.targetMilestone }),
			}),
		);
		return settle(state, built, 'delete', { dryRun: input.dryRun === true, hasActiveRuns });
	});
}

export async function reassignMilestones(
	ctx: MilestoneContext,
	projectId: string,
	input: { dryRun?: boolean },
	hasActiveRuns: HasActiveRuns,
): Promise<ProjectMilestonePlanDto> {
	return guardedState(ctx, projectId, async (state) => {
		const built = plan(state, (current) =>
			planMilestoneReassign(current.roadmap, current.features),
		);
		return settle(state, built, 'reassign', { dryRun: input.dryRun === true, hasActiveRuns });
	});
}
