// Every dashboard write to a project's `.aidd` records waits for the write before it, in this process
// or another, then applies on top of it (remediation-20261217-roadmap-writers-join-milestone-guard,
// Roger #103146).

import { afterEach, describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ProjectFeatureService } from '../../backend/src/services/project/featureService.ts';
import { withMetadataGuard } from '../../backend/src/services/project/metadataGuard.ts';
import { writeProjectNotes } from '../../backend/src/services/project/notes.ts';
import { submitProjectReport } from '../../backend/src/services/projectReports.ts';
import { withMetadataWriteClaim } from '../../shared/src/metadata/metadata-write-claim.ts';
import { removeSeededProjects, seedProject } from './_helpers/milestone-project.ts';

afterEach(removeSeededProjects);

const FEATURE = 'one';

interface Roadmap {
	features: Record<string, { milestone: string }>;
	milestones: Record<string, unknown>;
}

async function seed(): Promise<string> {
	const dir = await seedProject([{ directory: FEATURE, milestone: 'v1.0' }], ['v1.0', 'v2.0']);
	const init = Bun.spawnSync(['git', '-C', dir, 'init', '-q'], { windowsHide: true });
	expect(init.exitCode).toBe(0);
	return dir;
}

function service(dir: string): ProjectFeatureService {
	return new ProjectFeatureService({
		invalidateProjectListing: () => {},
		resolveDiscoveredProject: () => Promise.resolve(dir),
	});
}

const recordPath = (dir: string) => join(dir, '.aidd', 'features', FEATURE, 'feature.json');

async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, 'utf8')) as T;
}

const readRoadmap = (dir: string) => readJson<Roadmap>(join(dir, '.aidd', 'roadmap.json'));

type Hold = <T>(projectDir: string, work: () => Promise<T>) => Promise<T>;

/** Hold the project's records, start `write`, prove it waits, change the records, then let go. */
async function whileHeld(
	hold: Hold,
	dir: string,
	change: () => Promise<void>,
	write: () => Promise<unknown>,
): Promise<void> {
	let settled = false;
	let writing: Promise<unknown> | undefined;
	await hold(dir, async () => {
		writing = write().then(() => (settled = true));
		await Bun.sleep(250);
		expect(settled).toBe(false);
		await change();
	});
	await writing;
	expect(settled).toBe(true);
}

// The first holds it as another dashboard request does, the second as a run publishing a hold does.
describe.each([
	['another dashboard write', withMetadataGuard as Hold],
	['another process', withMetadataWriteClaim as Hold],
])('while %s holds the records', (_name, hold) => {
	test('a metadata edit waits, and keeps what was written', async () => {
		const dir = await seed();
		const change = async () => {
			const record = await readJson<object>(recordPath(dir));
			await writeFile(recordPath(dir), JSON.stringify({ ...record, notes: ['published'] }));
		};
		await whileHeld(hold, dir, change, () =>
			service(dir).updateFeatureMetadata('p', FEATURE, { spec: 'edited' }),
		);
		expect(await readJson<object>(recordPath(dir))).toMatchObject({
			notes: ['published'],
			spec: 'edited',
		});
	});

	test('a feature milestone change and a filed report wait, and lose nothing', async () => {
		const dir = await seed();
		const path = join(dir, '.aidd', 'roadmap.json');
		const change = async () => {
			const roadmap = await readRoadmap(dir);
			const milestones = { ...roadmap.milestones, 'v3.0': { priority: 3 } };
			await writeFile(path, JSON.stringify({ ...roadmap, milestones }));
		};
		await whileHeld(hold, dir, change, () =>
			Promise.all([
				service(dir).updateFeatureMilestone('p', FEATURE, 'v2.0'),
				submitProjectReport(dir, { description: 'The list is empty', kind: 'bug' }),
			]),
		);
		const roadmap = await readRoadmap(dir);
		expect(Object.keys(roadmap.milestones)).toEqual(['v1.0', 'v2.0', 'v3.0']);
		expect(roadmap.features[FEATURE]?.milestone).toBe('v2.0');
		expect(Object.keys(roadmap.features)).toHaveLength(2);
	});
});

test('a write to another project does not wait', async () => {
	const held = await seed();
	const other = await seed();
	await withMetadataGuard(held, async () => {
		await writeProjectNotes(other, 'side by side\n');
	});
	expect(await readFile(join(other, '.aidd', 'notes.md'), 'utf8')).toBe('side by side\n');
});

test('a project without git is written with no claim files left in .aidd', async () => {
	const dir = await seedProject([], ['v1.0']);
	await mkdir(join(dir, '.aidd'), { recursive: true });
	await writeProjectNotes(dir, 'plain\n');
	const files = [...new Glob('**/*').scanSync({ cwd: join(dir, '.aidd'), dot: true })];
	expect(files.sort()).toEqual(['notes.md', 'roadmap.json']);
});

// A new writer of these files has to be added here on purpose, by someone who put it in the guard.
test('only these services write a record or the roadmap, all inside the guard', async () => {
	const root = join(import.meta.dir, '..', '..', 'backend', 'src');
	const writes = /\.writeRoadmap\(|\.writeFeature\(|\bremoveFeatureRecord\(|\bdismissFinding\(/;
	const writers: string[] = [];
	for (const path of new Glob('**/*.ts').scanSync({ cwd: root })) {
		if (writes.test(await readFile(join(root, path), 'utf8')))
			writers.push(path.replaceAll('\\', '/'));
	}
	expect(writers.sort()).toEqual([
		'services/project/featureDispositions.ts',
		'services/project/features.ts',
		'services/project/milestones.ts',
		'services/projectReports.ts',
	]);
});
