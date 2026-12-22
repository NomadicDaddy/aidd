import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import { ProjectFeatureService } from '../../backend/src/services/project/featureService.ts';
import {
	ProjectListingCache,
	type ProjectListingCacheValue,
} from '../../backend/src/services/project/metadataCache.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// remediation-20261222-panel-feature-writes-leave-the-dashboard-stale: a feature write from the
// panel reached disk, but the project listing cache kept serving the old summary, because the
// read right after the write landed inside the cache's fingerprint memo. Each test warms the
// listing first, makes one write, and reads the listing at once, as the Dashboard does.

const FINGERPRINT = `f1-${'a'.repeat(64)}`;
const roots: string[] = [];
const noRuns = () => Promise.resolve(false);

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => removeTempTree(root)));
});

const records: Record<string, Record<string, unknown>> = {
	finding: {
		auditSource: 'SECURITY',
		fingerprint: FINGERPRINT,
		status: 'backlog',
		title: 'Finding',
	},
	gone: { status: 'backlog', title: 'Gone' },
	parked: { status: 'waiting_approval', title: 'Parked' },
	plain: { priority: 3, status: 'backlog', title: 'Plain' },
	stuck: {
		blockingContext: {
			commands: [],
			kind: 'flailing',
			outputExcerpt: '',
			parkedAt: '2026-12-22T00:00:00.000Z',
			reason: 'flailing',
			waitsOn: 'A person decides.',
		},
		status: 'blocked',
		title: 'Stuck',
	},
};

function service(root: string): ProjectService {
	return new ProjectService({
		allowedOrigins: [],
		allowedRoots: [root],
		allowRemote: false,
		autoChainLimit: 3,
		autoChainRuns: false,
		dataDir: join(root, 'data'),
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules', 'data'],
		maxConcurrentRuns: 2,
		maxConcurrentRunsPerProject: 2,
		port: 3210,
		showSpernakitProject: false,
		spernakitFleetManifest: null,
		spernakitInitScript: null,
		spernakitTemplateRef: null,
		spernakitTemplateRepo: 'NomadicDaddy/spernakit',
		templates: [],
		traceDataMovement: false,
		useWorktrees: false,
	});
}

interface Probe {
	id: string;
	invalidated: string[];
	projectDir: string;
	projects: ProjectService;
}

async function seedProbe(): Promise<{ projectDir: string; root: string }> {
	const root = canonicalProjectPath(await testTempDir('aidd-feature-write-listing-'));
	roots.push(root);
	const projectDir = join(root, 'probe');
	const features: Record<string, unknown> = {};
	for (const [id, record] of Object.entries(records)) {
		await mkdir(join(projectDir, '.aidd', 'features', id), { recursive: true });
		const body = { dependencies: [], id, passes: false, ...record };
		await writeFile(
			join(projectDir, '.aidd', 'features', id, 'feature.json'),
			`${JSON.stringify(body)}\n`,
		);
		features[id] = { dependencies: [], milestone: 'MVP' };
	}
	const milestones = { MVP: { priority: 1 }, v2: { priority: 2 } };
	await writeFile(
		join(projectDir, '.aidd', 'roadmap.json'),
		`${JSON.stringify({ features, milestones })}\n`,
	);
	return { projectDir, root };
}

// A project whose listing has been read once, so the cache holds a warm entry for it. Every call
// to the listing invalidation is recorded and still passed on.
async function warmProbe(): Promise<Probe> {
	const { projectDir, root } = await seedProbe();
	const projects = service(root);
	const invalidated: string[] = [];
	const invalidate = projects.invalidateProjectListing.bind(projects);
	projects.invalidateProjectListing = (dir: string) => {
		invalidated.push(dir);
		invalidate(dir);
	};
	const probe = { id: encodeProjectId(projectDir), invalidated, projectDir, projects };
	// The warm read: its entry is what a stale listing would serve.
	expect((await statusOf(probe, 'parked'))?.status).toBe('waiting_approval');
	return probe;
}

async function summaryOf(probe: Probe) {
	const listings = await probe.projects.listProjectListings();
	const listing = listings.projects.find((entry) => entry.summary.path === probe.projectDir);
	if (!listing) throw new Error('the probe project is not listed');
	return listing.summary;
}

async function statusOf(probe: Probe, featureId: string) {
	return (await summaryOf(probe)).featureStatus.find((entry) => entry.id === featureId);
}

describe('a panel feature write and the listing read right after it', () => {
	test('Defer on a waiting record: the next read has it deferred', async () => {
		const probe = await warmProbe();
		await probe.projects.features.updateFeatureStatus(probe.id, 'parked', 'deferred', noRuns);
		const stats = (await summaryOf(probe)).featureStats;
		expect(stats.waitingApproval).toBe(0);
		expect(stats.deferred).toBe(1);
		// The projects list reads the same cache as the Dashboard summary.
		const list = await probe.projects.listProjects();
		const row = list.projects.find((project) => project.path === probe.projectDir);
		expect(row?.featureStats.waitingApproval).toBe(0);
	});

	test('Return to backlog on a blocked record: the next read has it in backlog', async () => {
		const probe = await warmProbe();
		await probe.projects.features.updateFeatureStatus(probe.id, 'stuck', 'backlog', noRuns);
		expect((await statusOf(probe, 'stuck'))?.status).toBe('backlog');
	});

	test('Approve: the next read no longer counts the record as waiting', async () => {
		const probe = await warmProbe();
		await probe.projects.features.approveFeature(probe.id, 'parked', {
			decision: null,
			decisionRequired: false,
		});
		expect((await summaryOf(probe)).featureStats.waitingApproval).toBe(0);
	});

	test('Delete and dismiss: the next read no longer lists the record', async () => {
		const probe = await warmProbe();
		await probe.projects.features.deleteFeature(probe.id, 'gone');
		expect(await statusOf(probe, 'gone')).toBeUndefined();
		await probe.projects.features.dismissFeature(probe.id, 'finding', { reason: 'other' });
		expect(await statusOf(probe, 'finding')).toBeUndefined();
	});

	test('A metadata change: the next read has the new priority', async () => {
		const probe = await warmProbe();
		await probe.projects.features.updateFeatureMetadata(probe.id, 'plain', { priority: 1 });
		expect((await statusOf(probe, 'plain'))?.priority).toBe(1);
	});

	test('A milestone change: the next read counts the record in its new milestone', async () => {
		const probe = await warmProbe();
		expect((await summaryOf(probe)).metadata.roadmap?.milestones.v2?.total).toBe(0);
		await probe.projects.features.updateFeatureMilestone(probe.id, 'plain', 'v2');
		expect((await summaryOf(probe)).metadata.roadmap?.milestones.v2?.total).toBe(1);
		expect(probe.invalidated).toEqual([probe.projectDir]);
	});

	test('A refused write clears nothing and the listing still reads the same', async () => {
		const probe = await warmProbe();
		await expect(
			probe.projects.features.updateFeatureStatus(probe.id, 'parked', 'backlog', noRuns),
		).rejects.toThrow('a feature waiting on approval can only be deferred');
		expect(probe.invalidated).toEqual([]);
		expect((await statusOf(probe, 'parked'))?.status).toBe('waiting_approval');
	});
});

// The Dashboard's own race: a refetch already computing when the click lands. Its result was read
// before the write, so it must not become the cached listing once the write has cleared it.
describe('a listing read in flight when the write lands', () => {
	test('does not put the old listing back', async () => {
		const { projectDir } = await seedProbe();
		const cache = new ProjectListingCache();
		const features = new ProjectFeatureService({
			invalidateProjectListing: (dir) => cache.invalidate(dir),
			resolveDiscoveredProject: () => Promise.resolve(projectDir),
		});
		const listing = (name: string) =>
			({ prioritySummary: {}, summary: { name } }) as unknown as ProjectListingCacheValue;

		// The order at the cache boundary: the old compute has entered (its fingerprint is read)
		// before the write starts, and is released only after the write has finished.
		let entered = () => {};
		const computeEntered = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const inFlight = cache.getOrCompute(projectDir, async () => {
			entered();
			await held;
			return listing('before the write');
		});
		try {
			await computeEntered;
			await features.updateFeatureStatus('probe', 'parked', 'deferred', noRuns);
		} finally {
			release();
		}
		expect((await inFlight).summary.name).toBe('before the write');

		const next = await cache.getOrCompute(projectDir, async () => listing('after the write'));
		expect(next.summary.name).toBe('after the write');
	});
});
