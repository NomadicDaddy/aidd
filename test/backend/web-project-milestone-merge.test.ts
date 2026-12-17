// milestones-merge-to-target (plan r4, Roger #102369): POST /:id/milestones/merge previews and
// applies as one request with dryRun flipped, binds the apply to the preview's token, and applies
// under the checkout lease inside the milestone guard every dashboard milestone operation shares.

import { acquireCheckoutLease } from 'aidd-shared/metadata/checkout-leases';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { afterEach, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { MilestoneContext } from '../../backend/src/services/project/milestoneState.ts';
import type { ProjectMilestoneMergePlanDto } from '../../backend/src/types/project/milestones.ts';

import { HttpError } from '../../backend/src/services/errors.ts';
import { mergeMilestones } from '../../backend/src/services/project/milestoneMerge.ts';
import {
	createApp,
	readRoadmapFile,
	removeSeededProjects,
	seedProject,
	send,
} from './_helpers/milestone-project.ts';

afterEach(removeSeededProjects);

/** The service context the route builds, for calling mergeMilestones directly. */
function contextFor(dir: string): MilestoneContext {
	return {
		resolveDiscoveredProject: () => Promise.resolve(dir),
		storeForProject: () => Promise.resolve(new FileAiddStore(dir)),
	};
}

const MILESTONES = ['MVP', 'v1.0', 'v1.1', 'v2.0'];

function seedThree(): Promise<string> {
	return seedProject(
		[
			{ directory: 'a', milestone: 'v1.0' },
			{ directory: 'b', milestone: 'v1.1' },
			{ directory: 'c', milestone: 'MVP' },
		],
		MILESTONES,
	);
}

const MERGE = { milestones: ['v1.0', 'v1.1'], targetMilestone: 'v2.0' };

async function preview(
	app: ReturnType<typeof createApp>,
	body: object = MERGE,
): Promise<ProjectMilestoneMergePlanDto> {
	const response = await send(app, 'POST', '/merge', { ...body, dryRun: true });
	expect(response.status).toBe(200);
	return (await response.json()) as ProjectMilestoneMergePlanDto;
}

function apply(app: ReturnType<typeof createApp>, planToken: string, body: object = MERGE) {
	return send(app, 'POST', '/merge', { ...body, expectPlanToken: planToken });
}

async function messageOf(response: Response): Promise<string> {
	return JSON.stringify(await response.json());
}

describe('POST /:id/milestones/merge', () => {
	test('the preview writes nothing; the apply with its token merges in one write', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const before = await readRoadmapFile(dir);
		const plan = await preview(app);
		expect(plan.applied).toBe(false);
		expect(plan.removedMilestones).toEqual(['v1.0', 'v1.1']);
		expect(plan.moves).toEqual([
			{ featureDirectory: 'a', from: 'v1.0', reason: 'delete-cascade', to: 'v2.0' },
			{ featureDirectory: 'b', from: 'v1.1', reason: 'delete-cascade', to: 'v2.0' },
		]);
		expect(plan.planToken).toMatch(/^[0-9a-f]{64}$/);
		expect(await readRoadmapFile(dir)).toBe(before);

		const response = await apply(app, plan.planToken);
		expect(response.status).toBe(200);
		const applied = (await response.json()) as ProjectMilestoneMergePlanDto;
		expect(applied.applied).toBe(true);
		expect(applied.planToken).toBe(plan.planToken);
		const roadmap = JSON.parse(await readRoadmapFile(dir)) as {
			features: Record<string, { milestone: string }>;
			milestones: Record<string, { priority: number }>;
		};
		expect(Object.keys(roadmap.milestones)).toEqual(['MVP', 'v2.0']);
		expect(roadmap.features.a?.milestone).toBe('v2.0');
		expect(roadmap.features.b?.milestone).toBe('v2.0');
		expect(roadmap.features.c?.milestone).toBe('MVP');
	});

	test('an apply without a token, or with a stale one, is refused and writes nothing', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const missing = await send(app, 'POST', '/merge', MERGE);
		expect(missing.status).toBe(400);
		const plan = await preview(app);
		const edit = await send(app, 'PATCH', '/MVP', { description: 'changed after the preview' });
		expect(edit.status).toBe(200);
		const edited = await readRoadmapFile(dir);
		const stale = await apply(app, plan.planToken);
		expect(stale.status).toBe(409);
		expect(await messageOf(stale)).toContain('preview it again');
		expect(await readRoadmapFile(dir)).toBe(edited);
	});

	test('a target in the selection, an unknown milestone, and every milestone are refused', async () => {
		const app = createApp(await seedThree());
		const inSelection = { milestones: ['v1.0'], targetMilestone: 'v1.0', dryRun: true };
		expect((await send(app, 'POST', '/merge', inSelection)).status).toBe(400);
		const unknown = { milestones: ['nope'], targetMilestone: 'v2.0', dryRun: true };
		expect((await send(app, 'POST', '/merge', unknown)).status).toBe(404);
		const every = { milestones: MILESTONES, targetMilestone: 'nope', dryRun: true };
		expect((await send(app, 'POST', '/merge', every)).status).toBe(409);
	});

	test('an empty milestone previews with no moves and still lists its removal', async () => {
		const app = createApp(await seedThree());
		const plan = await preview(app, { milestones: ['v2.0'], targetMilestone: 'MVP' });
		expect(plan.removedMilestones).toEqual(['v2.0']);
		expect(plan.moves).toEqual([]);
	});

	test('a live worktree run past setup, holding no lease, is refused by the run check', async () => {
		const dir = await seedThree();
		const plan = await preview(createApp(dir));
		const before = await readRoadmapFile(dir);
		const response = await apply(createApp(dir, true), plan.planToken);
		expect(response.status).toBe(409);
		expect(await messageOf(response)).toContain('active runs');
		expect(await readRoadmapFile(dir)).toBe(before);
	});
});

describe('the checkout lease and the milestone guard', () => {
	test('a held checkout lease refuses a merge, while an edit and an append still apply', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const plan = await preview(app);
		const lease = await acquireCheckoutLease({
			executionDir: dir,
			pid: process.pid,
			runId: 'held',
		});
		expect(lease.acquired).toBe(true);
		try {
			const before = await readRoadmapFile(dir);
			const merge = await apply(app, plan.planToken);
			expect(merge.status).toBe(409);
			expect(await messageOf(merge)).toContain('checkout is in use (held by held)');
			expect(await readRoadmapFile(dir)).toBe(before);
			expect(
				(await send(app, 'PATCH', '/MVP', { description: 'still editable' })).status,
			).toBe(200);
			expect((await send(app, 'POST', '', { name: 'v9.0' })).status).toBe(200);
		} finally {
			if (lease.acquired) await lease.release();
		}
	});

	test('a volume whose locality is unproven refuses the apply with the lease reason', async () => {
		const dir = await seedThree();
		const ctx = contextFor(dir);
		const plan = await mergeMilestones(ctx, 'p', { ...MERGE, dryRun: true }, () =>
			Promise.resolve(false),
		);
		const refused = mergeMilestones(
			ctx,
			'p',
			{ ...MERGE, expectPlanToken: plan.planToken },
			() => Promise.resolve(false),
			{ platform: 'darwin' },
		);
		await expect(refused).rejects.toBeInstanceOf(HttpError);
		await expect(refused).rejects.toThrow("The project's checkout is in use:");
	});

	test('merge first: an edit waiting on the guard lands after it, and both results stay', async () => {
		const dir = await seedThree();
		const plan = await preview(createApp(dir));
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const order: string[] = [];
		// The merge holds the guard inside its run check until the gate opens.
		const merging = mergeMilestones(
			contextFor(dir),
			'p',
			{ ...MERGE, expectPlanToken: plan.planToken },
			async () => {
				await gate;
				order.push('merge');
				return false;
			},
		);
		await Bun.sleep(20);
		const editing = send(createApp(dir), 'PATCH', '/MVP', {
			description: 'after the merge',
		}).then((response) => {
			order.push('edit');
			return response;
		});
		await Bun.sleep(20);
		expect(order).toEqual([]);
		release();
		const [merged, edited] = await Promise.all([merging, editing]);
		expect(order).toEqual(['merge', 'edit']);
		expect(merged.applied).toBe(true);
		expect(edited.status).toBe(200);
		const roadmap = JSON.parse(await readRoadmapFile(dir)) as {
			milestones: Record<string, { description?: string }>;
		};
		expect(Object.keys(roadmap.milestones)).toEqual(['MVP', 'v2.0']);
		expect(roadmap.milestones.MVP?.description).toBe('after the merge');
	});

	test('edit first: the merge preview is stale, the merge is refused, and the edit stays', async () => {
		const dir = await seedThree();
		const app = createApp(dir);
		const plan = await preview(app);
		expect((await send(app, 'PATCH', '/MVP', { description: 'before the merge' })).status).toBe(
			200,
		);
		const response = await apply(app, plan.planToken);
		expect(response.status).toBe(409);
		const roadmap = JSON.parse(await readRoadmapFile(dir)) as {
			milestones: Record<string, { description?: string }>;
		};
		expect(Object.keys(roadmap.milestones)).toEqual(MILESTONES);
		expect(roadmap.milestones.MVP?.description).toBe('before the merge');
	});

	test('a failed operation releases the guard', async () => {
		const dir = await seedThree();
		await writeFile(join(dir, '.aidd', 'roadmap.json'), '{ not json');
		const app = createApp(dir);
		expect((await send(app, 'POST', '/merge', { ...MERGE, dryRun: true })).status).toBe(400);
		expect((await send(app, 'GET', '')).status).toBe(400);
		expect((await send(app, 'POST', '/merge', { ...MERGE, dryRun: true })).status).toBe(400);
	});
});
