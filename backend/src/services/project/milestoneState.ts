import type { Feature } from 'aidd-shared/metadata/features';
import type { Roadmap } from 'aidd-shared/metadata/roadmap';
import type { FileAiddStore } from 'aidd-shared/metadata/store';

import { readAppVersion } from 'aidd-shared/metadata/app-version';

import type { FeatureContext } from './features.ts';

import { HttpError } from '../errors.ts';
import { withMilestoneGuard } from './milestoneGuard.ts';

// How a dashboard milestone operation reads the project: the roadmap, the features and the app
// version, inside the project's milestone guard (milestoneGuard.ts).

export type MilestoneContext = FeatureContext;

// Injected the same way deleteProject/moveProject take it, so the run store stays out of here.
export type HasActiveRuns = (projectPath: string) => Promise<boolean>;

export interface MilestoneState {
	/** The app's own version (app-version.ts), for the placement check in the view. */
	appVersion: null | string;
	features: Feature[];
	roadmap: Roadmap;
	store: FileAiddStore;
}

function isMissingFileError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'ENOENT'
	);
}

/**
 * The roadmap read failures every milestone operation answers the same way.
 * @param err What reading or parsing roadmap.json threw.
 * @returns The HTTP error to throw, or the original error when it is not a read failure.
 */
export function roadmapReadError(err: unknown): unknown {
	if (isMissingFileError(err)) return new HttpError('Project has no roadmap.json', 409);
	if (err instanceof Error) return new HttpError(err.message, 400);
	return err;
}

/**
 * Everything a plan needs besides the roadmap, read with the roadmap it is planned against.
 * @param store The project's metadata store.
 * @param roadmap The roadmap the plan is made from.
 * @returns The state a planner and writer take.
 */
export async function loadFeatureState(
	store: FileAiddStore,
	roadmap: Roadmap,
): Promise<MilestoneState> {
	return {
		appVersion: await readAppVersion(store.projectDir),
		features: await store.listFeatures({ includeAudit: true }),
		roadmap,
		store,
	};
}

export async function loadState(store: FileAiddStore): Promise<MilestoneState> {
	let roadmap: Roadmap;
	try {
		roadmap = await store.readRoadmap();
	} catch (err) {
		throw roadmapReadError(err);
	}
	return loadFeatureState(store, roadmap);
}

/**
 * Read, plan and write under the project's milestone guard, so no plan is prepared from a roadmap
 * another dashboard milestone operation is rewriting.
 * @param ctx Resolves the project's store.
 * @param projectId The project.
 * @param work The read, plan and write, given the project's store.
 * @returns What `work` returns.
 */
export async function underMilestoneGuard<T>(
	ctx: MilestoneContext,
	projectId: string,
	work: (store: FileAiddStore) => Promise<T>,
): Promise<T> {
	const store = await ctx.storeForProject(projectId);
	return withMilestoneGuard(store.projectDir, () => work(store));
}

export async function guardedState<T>(
	ctx: MilestoneContext,
	projectId: string,
	work: (state: MilestoneState) => Promise<T>,
): Promise<T> {
	return underMilestoneGuard(ctx, projectId, async (store) => work(await loadState(store)));
}
