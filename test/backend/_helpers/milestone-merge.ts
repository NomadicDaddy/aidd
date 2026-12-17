// The merge fixtures shared by the milestone-merge route tests: a three-feature project, the merge
// they preview and apply, and the service context for calling mergeMilestones directly.

import { FileAiddStore } from 'aidd-shared/metadata/store';

import type { MilestoneContext } from '../../../backend/src/services/project/milestoneState.ts';
import type { ProjectMilestoneMergePlanDto } from '../../../backend/src/types/project/milestones.ts';

import { type createApp, seedProject, send } from './milestone-project.ts';

/** The service context the route builds, for calling mergeMilestones directly. */
export function contextFor(dir: string): MilestoneContext {
	return {
		resolveDiscoveredProject: () => Promise.resolve(dir),
		storeForProject: () => Promise.resolve(new FileAiddStore(dir)),
	};
}

export const MILESTONES = ['MVP', 'v1.0', 'v1.1', 'v2.0'];

export function seedThree(): Promise<string> {
	return seedProject(
		[
			{ directory: 'a', milestone: 'v1.0' },
			{ directory: 'b', milestone: 'v1.1' },
			{ directory: 'c', milestone: 'MVP' },
		],
		MILESTONES,
	);
}

export const MERGE = { milestones: ['v1.0', 'v1.1'], targetMilestone: 'v2.0' };

export async function preview(
	app: ReturnType<typeof createApp>,
	body: object = MERGE,
): Promise<ProjectMilestoneMergePlanDto> {
	const response = await send(app, 'POST', '/merge', { ...body, dryRun: true });
	if (response.status !== 200) throw new Error(`preview returned ${String(response.status)}`);
	return (await response.json()) as ProjectMilestoneMergePlanDto;
}

export function apply(app: ReturnType<typeof createApp>, planToken: string, body: object = MERGE) {
	return send(app, 'POST', '/merge', { ...body, expectPlanToken: planToken });
}
