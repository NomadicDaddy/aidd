import type { MilestoneMergePlan } from 'aidd-shared/metadata/roadmap-milestones';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { sha256Json } from 'aidd-shared/content-hash';
import { acquireCheckoutLease } from 'aidd-shared/metadata/checkout-leases';
import { sha256OrAbsent } from 'aidd-shared/metadata/records/snapshot';
import { planMilestoneMerge } from 'aidd-shared/metadata/roadmap-milestones';
import { parseRoadmapFile } from 'aidd-shared/metadata/store';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type {
	MilestoneMergeInputDto,
	ProjectMilestoneMergePlanDto,
} from '../../types/project/milestones.ts';

import { HttpError } from '../errors.ts';
import { plan, planResult, writePlan } from './milestones.ts';
import {
	type HasActiveRuns,
	loadFeatureState,
	type MilestoneContext,
	type MilestoneState,
	roadmapReadError,
	underMilestoneGuard,
} from './milestoneState.ts';

interface LoadedMerge {
	plan: MilestoneMergePlan;
	state: MilestoneState;
	token: string;
}

/** Test seams: the platform the checkout lease judges locality for. */
export interface MergeOptions {
	platform?: NodeJS.Platform;
}

/**
 * Read roadmap.json once, plan from those exact bytes, and bind the token to them and to everything
 * the preview shows, so any change between preview and apply asks for a new preview.
 * @param store The project's metadata store.
 * @param input The selection and target.
 * @returns The plan, the state it was made from, and its token.
 */
async function loadMerge(
	store: FileAiddStore,
	input: MilestoneMergeInputDto,
): Promise<LoadedMerge> {
	const filePath = join(store.metadataDir, 'roadmap.json');
	let raw: string;
	let state: MilestoneState;
	try {
		raw = await readFile(filePath, 'utf8');
		state = await loadFeatureState(store, parseRoadmapFile(raw, filePath));
	} catch (err) {
		throw roadmapReadError(err);
	}
	const built = plan(state, (current) =>
		planMilestoneMerge(
			current.roadmap,
			current.features,
			input.milestones,
			input.targetMilestone,
		),
	);
	const token = sha256Json({
		moves: built.moves,
		removedMilestones: built.removedMilestones,
		roadmap: built.roadmap,
		source: sha256OrAbsent(raw),
		violations: built.violations,
		warnings: built.warnings,
	});
	return { plan: built, state, token };
}

function result(loaded: LoadedMerge, applied: boolean): ProjectMilestoneMergePlanDto {
	return {
		...planResult(loaded.state, loaded.plan, applied),
		planToken: loaded.token,
		removedMilestones: loaded.plan.removedMilestones,
	};
}

/**
 * Hold the project's checkout lease across the fresh read, the run check, the token check and the
 * write. The lease keeps out run start, finalize, other lease holders and an `aidd records` apply. A
 * worktree run past setup has released it, so the active-run check under it is what keeps that run
 * out. A process that doesn't take the lease (a hand edit) is outside this boundary.
 * @param projectDir The project's directory.
 * @param options Test seams.
 * @param work What runs while the lease is held.
 * @returns What `work` returns.
 */
async function withMergeLease<T>(
	projectDir: string,
	options: MergeOptions,
	work: () => Promise<T>,
): Promise<T> {
	const lease = await acquireCheckoutLease({
		executionDir: projectDir,
		pid: process.pid,
		...(options.platform === undefined ? {} : { platform: options.platform }),
		runId: `milestones-${crypto.randomUUID()}`,
	});
	if (!lease.acquired) {
		const holder = lease.holder === null ? '' : ` (held by ${lease.holder.runId})`;
		const reason = lease.reason === undefined ? '' : `: ${lease.reason}`;
		throw new HttpError(`The project's checkout is in use${holder}${reason}`, 409);
	}
	try {
		return await work();
	} finally {
		await lease.release();
	}
}

async function applyMerge(
	store: FileAiddStore,
	input: MilestoneMergeInputDto,
	hasActiveRuns: HasActiveRuns,
	options: MergeOptions,
): Promise<ProjectMilestoneMergePlanDto> {
	return withMergeLease(store.projectDir, options, async () => {
		const loaded = await loadMerge(store, input);
		if (await hasActiveRuns(store.projectDir)) {
			throw new HttpError(
				'Project has active runs — a milestone merge waits until they end',
				409,
			);
		}
		if (loaded.token !== input.expectPlanToken) {
			throw new HttpError('The merge changed since its preview; preview it again', 409);
		}
		await writePlan(loaded.state, loaded.plan, 'merge');
		return result(loaded, true);
	});
}

/**
 * Merge milestones into one target. The preview and the apply are the same request with `dryRun`
 * flipped; the apply also sends the preview's `planToken` and runs under the checkout lease, inside
 * the milestone guard every dashboard milestone operation shares.
 * @param ctx Resolves the project's store.
 * @param projectId The project.
 * @param input The selection, target, dryRun and, for an apply, the preview's token.
 * @param hasActiveRuns Whether the project has a run in flight.
 * @param options Test seams.
 * @returns The preview, or the applied result.
 */
export async function mergeMilestones(
	ctx: MilestoneContext,
	projectId: string,
	input: MilestoneMergeInputDto,
	hasActiveRuns: HasActiveRuns,
	options: MergeOptions = {},
): Promise<ProjectMilestoneMergePlanDto> {
	const dryRun = input.dryRun === true;
	if (!dryRun && input.expectPlanToken === undefined) {
		throw new HttpError('Preview the merge first: an apply needs its preview’s planToken', 400);
	}
	return underMilestoneGuard(ctx, projectId, async (store) =>
		dryRun
			? result(await loadMerge(store, input), false)
			: applyMerge(store, input, hasActiveRuns, options),
	);
}
