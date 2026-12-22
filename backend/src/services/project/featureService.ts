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

/** What the feature service needs from ProjectService: the project resolver, and the listing
 * invalidation each successful write calls. */
export interface ProjectFeatureHost {
	invalidateProjectListing(projectDir: string): void;
	resolveDiscoveredProject(projectId: string): Promise<string>;
}

// Feature CRUD delegators, split out of ProjectService so that facade stays within the
// modularity budget. Builds its FeatureContext from the shared project resolver, and runs every
// write inside the project's metadata guard.
export class ProjectFeatureService {
	private readonly host: ProjectFeatureHost;

	constructor(host: ProjectFeatureHost) {
		this.host = host;
	}

	private context(): FeatureContext {
		return {
			resolveDiscoveredProject: (id) => this.host.resolveDiscoveredProject(id),
			storeForProject: async (id) =>
				new FileAiddStore(await this.host.resolveDiscoveredProject(id)),
		};
	}

	// The Dashboard and project listings are cached per project. A write that succeeds clears
	// that project's entry, so the read that follows it sees the change. A write that throws
	// leaves the entry alone, even if it changed disk before failing (a dismissal can record its
	// decision, or a delete remove the folder, before a later step throws). That old entry can be
	// served even after the fingerprint memo expires, while the cache revalidates behind it.
	private async guarded<T>(projectId: string, write: () => Promise<T>): Promise<T> {
		const projectDir = await this.host.resolveDiscoveredProject(projectId);
		const result = await withMetadataGuard(projectDir, write);
		this.host.invalidateProjectListing(projectDir);
		return result;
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
