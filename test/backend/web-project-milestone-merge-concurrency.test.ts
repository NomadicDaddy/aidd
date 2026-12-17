// milestones-merge-to-target, plan r3 §5 and r4 §4 (Morticia #102390): two applies on one token,
// a token that covers warnings, and a guard keyed per project.

import { afterEach, describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { withMilestoneGuard } from '../../backend/src/services/project/milestoneGuard.ts';
import { apply, MERGE, MILESTONES, preview, seedThree } from './_helpers/milestone-merge.ts';
import {
	createApp,
	readRoadmapFile,
	removeSeededProjects,
	send,
} from './_helpers/milestone-project.ts';

afterEach(removeSeededProjects);

interface RoadmapOnDisk {
	features: Record<string, { milestone: string }>;
	milestones: Record<string, { priority: number }>;
}

describe('milestone merge concurrency', () => {
	test('two applies on the same token: exactly one writes, the other is refused', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const plan = await preview(app);
		const responses = await Promise.all([
			apply(app, plan.planToken),
			apply(app, plan.planToken),
		]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
		const loser = responses.find((response) => response.status === 409);
		expect(await loser?.json()).toMatchObject({ code: 'stale_preview' });
		// The file is the winner's single write: the merge applied once, on the original roadmap.
		const roadmap = JSON.parse(await readRoadmapFile(dir)) as RoadmapOnDisk;
		expect(Object.keys(roadmap.milestones)).toEqual(['MVP', 'v2.0']);
		expect(roadmap.features.a?.milestone).toBe('v2.0');
		expect(roadmap.features.b?.milestone).toBe('v2.0');
		expect(roadmap.features.c?.milestone).toBe('MVP');
	});

	test('a target removed after the preview makes the apply a stale preview, with no write', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const plan = await preview(app);
		expect((await send(app, 'DELETE', '/v2.0', {})).status).toBe(200);
		const afterDelete = await readRoadmapFile(dir);
		const response = await apply(app, plan.planToken);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: 'stale_preview' });
		expect(await readRoadmapFile(dir)).toBe(afterDelete);
	});

	test('a change to a warning alone, with the same moves and roadmap, is refused', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const plan = await preview(app);
		expect(plan.warnings.some((warning) => warning.featureDirectory === 'a')).toBe(true);
		// Feature a's status is a warning input (past MVP while backlog), not a move or roadmap input.
		const featurePath = join(dir, '.aidd', 'features', 'a', 'feature.json');
		const feature = JSON.parse(await readFile(featurePath, 'utf8')) as Record<string, unknown>;
		await writeFile(
			featurePath,
			`${JSON.stringify({ ...feature, status: 'waiting_approval' }, null, 2)}\n`,
		);
		const fresh = await preview(app);
		expect(fresh.moves).toEqual(plan.moves);
		expect(fresh.warnings).not.toEqual(plan.warnings);
		const before = await readRoadmapFile(dir);
		const response = await apply(app, plan.planToken);
		expect(response.status).toBe(409);
		expect(await readRoadmapFile(dir)).toBe(before);
		expect(Object.keys((JSON.parse(before) as RoadmapOnDisk).milestones)).toEqual(MILESTONES);
	});

	test('a guard held on one project does not block another project', async () => {
		const held = await seedThree();
		const other = await seedThree();
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const holding = withMilestoneGuard(held, () => gate);
		let heldSettled = false;
		const waiting = send(createApp(held), 'POST', '/merge', { ...MERGE, dryRun: true }).then(
			(response) => {
				heldSettled = true;
				return response;
			},
		);
		const plan = await preview(createApp(other));
		expect(plan.removedMilestones).toEqual(['v1.0', 'v1.1']);
		expect(heldSettled).toBe(false);
		release();
		await holding;
		expect((await waiting).status).toBe(200);
	});
});
