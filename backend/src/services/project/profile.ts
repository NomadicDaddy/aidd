import { printJson } from 'aidd-shared/metadata/json-format';
import { metadataPath } from 'aidd-shared/metadata/paths';
import {
	projectProfilePath,
	readProjectAssuranceProfile,
	writeProjectAssuranceProfile,
} from 'aidd-shared/metadata/project-profile';
import { mkdir, writeFile } from 'node:fs/promises';

import type { ProjectDetailDto, ProjectProfileUpdateDto } from '../../types.ts';

import { recordDataMovement } from '../dataMovementTrace.ts';
import { HttpError } from '../errors.ts';
import {
	applyMaturityWaiverChange,
	type MaturityWaiverChange,
	type MaturityWaiverFile,
	maturityWaiverFilePath,
	readMaturityWaiverFile,
} from '../maturity/maturityWaivers.ts';
import { withMetadataGuard } from './metadataGuard.ts';

interface ProjectResolverContext {
	resolveDiscoveredProject: (projectId: string) => Promise<string>;
}

export interface ProfileContext extends ProjectResolverContext {
	invalidateProjectListing: (projectDir: string) => void;
}

export async function updateProjectProfile(
	ctx: ProfileContext,
	projectId: string,
	input: ProjectProfileUpdateDto,
): Promise<ProjectDetailDto['metadata']['profile']> {
	const projectDir = await ctx.resolveDiscoveredProject(projectId);
	try {
		const profile = await withMetadataGuard(projectDir, () =>
			writeProjectAssuranceProfile(projectDir, input),
		);
		recordDataMovement({
			category: 'metadata',
			operation: 'project.profile',
			status: 'success',
			summary: { projectId },
			target: projectProfilePath(projectDir),
		});
		ctx.invalidateProjectListing(projectDir);
		return profile;
	} catch (err) {
		if (err instanceof HttpError) throw err;
		if (err instanceof Error) throw new HttpError(err.message, 400);
		throw err;
	}
}

/**
 * Materialize `.aidd/project-profile.json` from the inferred profile (the maturity "create a
 * profile" action), through the same write and listing invalidation as an operator edit.
 * @param ctx Project resolution and listing invalidation.
 * @param projectId The discovered project to write the profile for.
 */
export async function ensureProjectProfile(ctx: ProfileContext, projectId: string): Promise<void> {
	const projectDir = await ctx.resolveDiscoveredProject(projectId);
	const inferred = await readProjectAssuranceProfile(projectDir);
	await updateProjectProfile(ctx, projectId, {
		authMode: inferred.authMode,
		bucket: inferred.bucket,
		criticality: inferred.criticality,
		dataSensitivity: inferred.dataSensitivity,
		deployment: inferred.deployment,
		derivesFromTemplate: inferred.derivesFromTemplate,
		externalIntegrations: inferred.externalIntegrations,
		hasCliBinary: inferred.hasCliBinary,
		publishesReleaseArchives: inferred.publishesReleaseArchives,
		shipsContainerImage: inferred.shipsContainerImage,
		...(inferred.notes ? { notes: inferred.notes } : {}),
	});
}

/**
 * Records one maturity row's waiver, or restores the row. The read, change and write happen inside
 * the metadata hold, so two tabs changing different rows each keep the other's change; the change
 * names one slug, so it can never carry a stale copy of the rest.
 * @param ctx Resolves the project.
 * @param projectId The project.
 * @param change The slug, its new state and, for a waiver, its reason or decision.
 * @returns The waiver file as written.
 */
export async function updateMaturityWaiver(
	ctx: ProfileContext,
	projectId: string,
	change: MaturityWaiverChange,
): Promise<MaturityWaiverFile> {
	if (change.state !== 'applicable' && (change.text?.trim() ?? '') === '') {
		throw new HttpError('A waiver needs its reason or decision.', 400);
	}
	const projectDir = await ctx.resolveDiscoveredProject(projectId);
	const targetPath = maturityWaiverFilePath(projectDir);
	const written = await withMetadataGuard(projectDir, async () => {
		const next = applyMaturityWaiverChange(await readMaturityWaiverFile(projectDir), change);
		await mkdir(metadataPath(projectDir), { recursive: true });
		await writeFile(targetPath, printJson({ ...next, updatedAt: new Date().toISOString() }));
		return next;
	});
	recordDataMovement({
		category: 'metadata',
		operation: 'maturity.waiver',
		status: 'success',
		summary: { projectId, state: change.state },
		target: targetPath,
	});
	// The listing is cached; without this the dashboard keeps the old coverage after Waive or Restore.
	ctx.invalidateProjectListing(projectDir);
	return written;
}
