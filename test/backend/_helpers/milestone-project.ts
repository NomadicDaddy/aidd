// A temporary aidd project with features and milestones, and the milestone routes mounted over it,
// for the milestone route tests (web-project-milestones, web-project-milestone-merge).

import { serializeRoadmap } from 'aidd-shared/metadata/roadmap';
import { Elysia } from 'elysia';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebContext } from '../../../backend/src/context.ts';

import { errorHandlerPlugin } from '../../../backend/src/plugins/errorHandler.ts';
import { createProjectMilestoneRoutes } from '../../../backend/src/routes/projectMilestones.ts';
import { ProjectMilestoneService } from '../../../backend/src/services/project/milestoneService.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { removeTempTree } from './remove-temp-tree.ts';

export const BASE = 'http://127.0.0.1:3210/api/v1/projects/anything/milestones';
const tempRoots: string[] = [];

export interface SeedFeature {
	dependencies?: string[];
	directory: string;
	id?: string;
	milestone: string;
	notes?: string | string[];
	passes?: boolean;
	priority?: number;
	shippedVersion?: string;
	status?: string;
}

export async function seedProject(features: SeedFeature[], milestones: string[]): Promise<string> {
	const dir = await testTempDir('aidd-milestones-');
	tempRoots.push(dir);
	const metadataDir = join(dir, '.aidd');
	// Default each feature's priority to its milestone's number, the value a record filed without
	// one is seeded with. Tests that need a different one set `priority` explicitly.
	const tier = (milestone: string) => milestones.indexOf(milestone) + 1;
	for (const feature of features) {
		await mkdir(join(metadataDir, 'features', feature.directory), { recursive: true });
		await writeFile(
			join(metadataDir, 'features', feature.directory, 'feature.json'),
			`${JSON.stringify(
				{
					id: feature.id ?? feature.directory,
					...(feature.dependencies ? { dependencies: feature.dependencies } : {}),
					...(feature.notes !== undefined ? { notes: feature.notes } : {}),
					passes: feature.passes ?? false,
					priority: feature.priority ?? tier(feature.milestone),
					...(feature.shippedVersion ? { shippedVersion: feature.shippedVersion } : {}),
					status: feature.status ?? 'backlog',
					title: feature.directory,
				},
				null,
				2,
			)}\n`,
		);
	}
	await mkdir(metadataDir, { recursive: true });
	await writeFile(
		join(metadataDir, 'roadmap.json'),
		serializeRoadmap({
			features: Object.fromEntries(
				features.map((feature) => [feature.directory, { milestone: feature.milestone }]),
			),
			milestones: Object.fromEntries(
				milestones.map((name, index) => [name, { priority: index + 1 }]),
			),
		}),
	);
	return dir;
}

export function createApp(projectDir: string, activeRuns = false) {
	const context = {
		projectService: {
			milestones: new ProjectMilestoneService(() => Promise.resolve(projectDir)),
		},
		runService: { hasActiveRunForProject: () => Promise.resolve(activeRuns) },
	} as unknown as WebContext;
	return new Elysia().use(errorHandlerPlugin).use(createProjectMilestoneRoutes(context));
}

export function send(
	app: ReturnType<typeof createApp>,
	method: string,
	path: string,
	body?: unknown,
) {
	return app.handle(
		new Request(`${BASE}${path}`, {
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			headers: { 'content-type': 'application/json' },
			method,
		}),
	);
}

export async function readRoadmapFile(dir: string): Promise<string> {
	return readFile(join(dir, '.aidd', 'roadmap.json'), 'utf8');
}

/** A temporary project directory with no .aidd at all, removed like a seeded one. */
export async function emptyProjectDir(): Promise<string> {
	const dir = await testTempDir('aidd-milestones-');
	tempRoots.push(dir);
	return dir;
}

/** Remove every project seeded since the last call; for an afterEach. */
export async function removeSeededProjects(): Promise<void> {
	while (tempRoots.length > 0) {
		const dir = tempRoots.pop();
		if (dir) await removeTempTree(dir);
	}
}
