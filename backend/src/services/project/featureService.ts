import type { Feature } from 'aidd-shared/metadata/features';
import type { Roadmap } from 'aidd-shared/metadata/roadmap';

import { FileAiddStore } from 'aidd-shared/metadata/store';

import type { ProjectFeatureDto } from '../../types.ts';
import type { HasActiveRuns } from './milestoneState.ts';
import type { FeatureApprovalInput, FindingDismissalInput } from './types.ts';

import {
	deleteFeature as deleteFeatureInternal,
	dismissFeature as dismissFeatureInternal,
} from './featureDispositions.ts';
import {
	approveFeature as approveFeatureInternal,
	type FeatureContext,
	type FeatureMetadataInput,
	readFeature as readFeatureInternal,
	updateFeatureMetadata as updateFeatureMetadataInternal,
	updateFeatureMilestone as updateFeatureMilestoneInternal,
	updateFeatureStatus as updateFeatureStatusInternal,
} from './features.ts';
import { withRoadmapMilestone } from './listings/featureMappers.ts';
import { withMetadataGuard } from './metadataGuard.ts';

// Feature CRUD delegators, split out of ProjectService so that facade stays within the
// modularity budget. Builds its FeatureContext from the shared project resolver, and runs every
// write inside the project's metadata guard.
export class ProjectFeatureService {
	private readonly resolveProject: (id: string) => Promise<string>;

	constructor(resolveProject: (id: string) => Promise<string>) {
		this.resolveProject = resolveProject;
	}

	private context(): FeatureContext {
		return {
			resolveDiscoveredProject: (id) => this.resolveProject(id),
			storeForProject: async (id) => new FileAiddStore(await this.resolveProject(id)),
		};
	}

	private async guarded<T>(projectId: string, write: () => Promise<T>): Promise<T> {
		return withMetadataGuard(await this.resolveProject(projectId), write);
	}

	async approveFeature(
		projectId: string,
		featureDirectory: string,
		input: FeatureApprovalInput,
	): Promise<Feature> {
		return this.guarded(projectId, () =>
			approveFeatureInternal(this.context(), projectId, featureDirectory, input),
		);
	}

	async deleteFeature(projectId: string, featureDirectory: string): Promise<{ id: string }> {
		return this.guarded(projectId, () =>
			deleteFeatureInternal(this.context(), projectId, featureDirectory),
		);
	}

	async dismissFeature(
		projectId: string,
		featureDirectory: string,
		input: FindingDismissalInput,
	): Promise<{ id: string }> {
		return this.guarded(projectId, () =>
			dismissFeatureInternal(this.context(), projectId, featureDirectory, input),
		);
	}

	// Answers with the same shape a list row has, plus the prose the list projection drops.
	async readFeature(projectId: string, featureDirectory: string): Promise<ProjectFeatureDto> {
		const { feature, roadmap } = await readFeatureInternal(
			this.context(),
			projectId,
			featureDirectory,
		);
		return withRoadmapMilestone(feature, roadmap);
	}

	async updateFeatureMetadata(
		projectId: string,
		featureDirectory: string,
		input: FeatureMetadataInput,
	): Promise<Feature> {
		return this.guarded(projectId, () =>
			updateFeatureMetadataInternal(this.context(), projectId, featureDirectory, input),
		);
	}

	async updateFeatureStatus(
		projectId: string,
		featureDirectory: string,
		statusInput: string,
		hasActiveRuns: HasActiveRuns,
	): Promise<Feature> {
		return this.guarded(projectId, () =>
			updateFeatureStatusInternal(
				this.context(),
				projectId,
				featureDirectory,
				statusInput,
				hasActiveRuns,
			),
		);
	}

	async updateFeatureMilestone(
		projectId: string,
		featureDirectory: string,
		milestoneInput: string,
	): Promise<{ feature: ProjectFeatureDto; roadmap: Roadmap }> {
		return this.guarded(projectId, () =>
			updateFeatureMilestoneInternal(
				this.context(),
				projectId,
				featureDirectory,
				milestoneInput,
			),
		);
	}
}
