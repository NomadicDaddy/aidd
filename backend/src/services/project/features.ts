import type { Roadmap } from 'aidd-shared/metadata/roadmap';

import { type Feature, heldForReview, isValidFeatureStatus } from 'aidd-shared/metadata/features';
import { WAITING_APPROVAL_INLINE_STATUS } from 'aidd-shared/metadata/features/statuses';
import { type FileAiddStore } from 'aidd-shared/metadata/store';
import { join } from 'node:path';

import type { ProjectFeatureDto } from '../../types.ts';
import type { HasActiveRuns } from './milestoneState.ts';

import { recordDataMovement } from '../dataMovementTrace.ts';
import { HttpError } from '../errors.ts';
import {
	type FeatureApprovalInput,
	PROJECT_FEATURE_STATUSES,
	type ProjectFeatureStatus,
} from './types.ts';

export interface FeatureContext {
	resolveDiscoveredProject(projectId: string): Promise<string>;
	storeForProject(projectId: string): Promise<FileAiddStore>;
}

export function assertFeatureDirectory(featureDirectory: string): string {
	if (
		featureDirectory.length === 0 ||
		featureDirectory === '.' ||
		featureDirectory === '..' ||
		featureDirectory.includes('/') ||
		featureDirectory.includes('\\')
	) {
		throw new HttpError('Invalid feature id', 400);
	}
	return featureDirectory;
}

function assertProjectFeatureStatus(status: string): ProjectFeatureStatus {
	if (!PROJECT_FEATURE_STATUSES.has(status as ProjectFeatureStatus)) {
		throw new HttpError(`Invalid feature status: ${status}`, 400);
	}
	return status as ProjectFeatureStatus;
}

function updatePassStateForStatus(feature: Feature, status: ProjectFeatureStatus): Feature {
	if (status === 'completed') return { ...feature, passes: true, status };
	if (feature.status === 'blocked' && status === 'backlog') {
		const { blockingContext: _cleared, ...rest } = feature;
		return { ...rest, passes: false, status };
	}
	return { ...feature, passes: false, status };
}

// Which inline status changes the panel may make. A backlog record, or one whose stored status is
// not a status at all, may take any status. `deferred` is the owner setting scope aside: it can be
// applied to a record that is waiting on approval or blocked as well, and a deferred record can
// only go back to backlog. A blocked record (a held one is refused first) may go back to backlog,
// dropping its park. Acceptance is given only by `aidd records close`, never completed here.
function assertInlineStatusChange(feature: Feature, next: ProjectFeatureStatus): void {
	const current = feature.status;
	if (current === 'awaiting_acceptance' || (next === 'completed' && feature.acceptanceContext)) {
		throw new HttpError(
			'A feature that waits for acceptance is completed with aidd records close --accepted-by and --evidence',
			409,
		);
	}
	if (current === 'backlog') return;
	if (typeof current === 'string' && !isValidFeatureStatus(current)) return;
	if (current === 'waiting_approval' && next === WAITING_APPROVAL_INLINE_STATUS) return;
	if (current === 'blocked' && (next === 'backlog' || next === 'deferred')) return;
	if (current === 'deferred') {
		if (next === 'backlog') return;
		throw new HttpError('A deferred feature can only be returned to backlog', 409);
	}
	throw new HttpError(
		'Only backlog or invalid-status features can be updated inline; a feature waiting on approval can only be deferred, and a blocked one deferred or returned to backlog',
		409,
	);
}

function isMissingFileError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'ENOENT'
	);
}

function assertRoadmapMilestone(roadmap: Roadmap, milestone: string): string {
	if (!Object.prototype.hasOwnProperty.call(roadmap.milestones, milestone)) {
		throw new HttpError(`Unknown roadmap milestone: ${milestone}`, 400);
	}
	return milestone;
}

async function readFeatureForMutation(
	store: FileAiddStore,
	featureDirectory: string,
): Promise<Feature> {
	try {
		return await store.readFeature(featureDirectory);
	} catch {
		throw new HttpError(`Feature not found: ${featureDirectory}`, 404);
	}
}

// The read half of the payload split: the project-detail listing drops the prose fields, so the
// one surface that renders them — the feature details dialog — asks for a single record here.
export async function readFeature(
	ctx: FeatureContext,
	projectId: string,
	featureDirectory: string,
): Promise<{ feature: Feature; roadmap: Roadmap | undefined }> {
	const store = await ctx.storeForProject(projectId);
	const directory = assertFeatureDirectory(featureDirectory);
	const feature = await readFeatureForMutation(store, directory);
	let roadmap: Roadmap | undefined;
	try {
		roadmap = await store.readRoadmap();
	} catch {
		// A project without a roadmap still has features; the milestone is simply null.
		roadmap = undefined;
	}
	return { feature, roadmap };
}

// A record held for review waits on a branch that hasn't reached main. Approving it, or moving its
// status inline (defer, then back to backlog), would erase the branch pin and put it back into
// selection while the held work still waits, so only aidd land and aidd records change move it.
function assertNotHeld(feature: Feature): void {
	const held = heldForReview(feature)?.held;
	if (held === undefined) return;
	throw new HttpError(
		`Held for review on ${held.branch} at ${held.head}; land its held work (with aidd land, or, for a pipeline session, the command its report gives once it ends), then complete it with aidd records change`,
		409,
	);
}

export async function approveFeature(
	ctx: FeatureContext,
	projectId: string,
	featureDirectory: string,
	input: FeatureApprovalInput,
): Promise<Feature> {
	const store = await ctx.storeForProject(projectId);
	const directory = assertFeatureDirectory(featureDirectory);
	const feature = await readFeatureForMutation(store, directory);
	assertNotHeld(feature);
	if (feature.status !== 'waiting_approval') {
		throw new HttpError('Only waiting_approval features can be approved', 409);
	}
	if (input.decisionRequired && !input.decision?.trim()) {
		throw new HttpError('Approval decision is required', 400);
	}
	// The blocking context is the question this approval answers; left behind, it kept an approved
	// feature reading as parked to the UI and to the next agent that reads feature.json.
	const { blockingContext: _answered, ...unblocked } = feature;
	const approvedFeature: Feature = {
		...unblocked,
		approval: {
			approvedAt: new Date().toISOString(),
			decision: input.decisionRequired ? input.decision : null,
			decisionRequired: input.decisionRequired,
			source: 'web-ui',
		},
		passes: false,
		status: 'backlog',
	};
	await store.writeFeature(approvedFeature);
	recordDataMovement({
		category: 'metadata',
		operation: 'feature.approve',
		status: 'success',
		summary: { decisionRequired: input.decisionRequired, featureId: directory },
		target: join(store.metadataDir, 'features', directory, 'feature.json'),
	});
	return approvedFeature;
}

export async function updateFeatureStatus(
	ctx: FeatureContext,
	projectId: string,
	featureDirectory: string,
	statusInput: string,
	hasActiveRuns: HasActiveRuns,
): Promise<Feature> {
	const store = await ctx.storeForProject(projectId);
	const directory = assertFeatureDirectory(featureDirectory);
	const feature = await readFeatureForMutation(store, directory);
	const status = assertProjectFeatureStatus(statusInput);
	assertNotHeld(feature);
	assertInlineStatusChange(feature, status);
	// A run restores any record that moved into or out of `deferred` during its iteration, because
	// it cannot tell an agent's edit from this one. Refusing here keeps a person's decision from
	// being accepted and then undone; the alternative was a guard that reverses the very thing it
	// exists to protect.
	if (
		(status === 'deferred' || feature.status === 'deferred') &&
		(await hasActiveRuns(store.projectDir))
	) {
		throw new HttpError(
			'A run is active in this project. A feature can be deferred, or returned to backlog, once it ends.',
			409,
		);
	}
	const updatedFeature = updatePassStateForStatus(feature, status);
	await store.writeFeature(updatedFeature);
	recordDataMovement({
		category: 'metadata',
		operation: 'feature.status',
		status: 'success',
		summary: { featureId: directory, nextStatus: status },
		target: join(store.metadataDir, 'features', directory, 'feature.json'),
	});
	return updatedFeature;
}

export interface FeatureMetadataInput {
	category?: null | string;
	notes?: string[];
	/** The feature's own priority. Nothing derives it from the milestone after the first seed. */
	priority?: number;
	spec?: string;
}

export async function updateFeatureMetadata(
	ctx: FeatureContext,
	projectId: string,
	featureDirectory: string,
	input: FeatureMetadataInput,
): Promise<Feature> {
	const store = await ctx.storeForProject(projectId);
	const directory = assertFeatureDirectory(featureDirectory);
	const feature = await readFeatureForMutation(store, directory);
	const category = input.category?.trim();
	const updatedFeature: Feature = {
		...feature,
		...(category ? { category } : {}),
		...(input.spec !== undefined ? { spec: input.spec } : {}),
		...(input.notes !== undefined ? { notes: input.notes } : {}),
		...(input.priority !== undefined ? { priority: input.priority } : {}),
	};
	if (input.category !== undefined && !category) delete updatedFeature.category;
	await store.writeFeature(updatedFeature);
	recordDataMovement({
		category: 'metadata',
		operation: 'feature.metadata',
		status: 'success',
		summary: {
			featureId: directory,
			fields: (Object.keys(input) as (keyof FeatureMetadataInput)[]).filter(
				(k) => input[k] !== undefined,
			),
		},
		target: join(store.metadataDir, 'features', directory, 'feature.json'),
	});
	return updatedFeature;
}

export async function updateFeatureMilestone(
	ctx: FeatureContext,
	projectId: string,
	featureDirectory: string,
	milestoneInput: string,
): Promise<{ feature: ProjectFeatureDto; roadmap: Roadmap }> {
	const store = await ctx.storeForProject(projectId);
	const directory = assertFeatureDirectory(featureDirectory);
	const feature = await readFeatureForMutation(store, directory);
	let roadmap: Roadmap;
	try {
		roadmap = await store.readRoadmap();
	} catch (err) {
		if (isMissingFileError(err)) throw new HttpError('Project has no roadmap.json', 409);
		if (err instanceof Error) throw new HttpError(err.message, 400);
		throw err;
	}
	const milestone = assertRoadmapMilestone(roadmap, milestoneInput);
	const updatedRoadmap: Roadmap = {
		...roadmap,
		features: {
			...roadmap.features,
			[directory]: {
				...(roadmap.features[directory] ?? {}),
				milestone,
			},
		},
	};
	await store.writeRoadmap(updatedRoadmap);
	recordDataMovement({
		category: 'metadata',
		operation: 'feature.milestone',
		status: 'success',
		summary: { featureId: directory, milestone },
		target: join(store.metadataDir, 'roadmap.json'),
	});
	return {
		feature: { ...feature, milestone },
		roadmap: updatedRoadmap,
	};
}
