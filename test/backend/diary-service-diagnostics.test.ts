import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WebContext } from '../../backend/src/context.ts';
import type { DbCommands } from '../../backend/src/db/commands.ts';
import type { ProjectService } from '../../backend/src/services/projectService.ts';

import { type WebDatabase, wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { createDiaryRoutes } from '../../backend/src/routes/diary.ts';
import { RECONCILE_TTL_MS } from '../../backend/src/services/diary/reconciler.ts';
import { DiaryService } from '../../backend/src/services/diaryService.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The diary files a scan couldn't read reach the diary page through the service, beside the
// entries that did read (diary-frontmatter-parse-failure-is-reported).

const BAD = "---\ntitle: 'Bad'\nsummary: 'Phillip\\'s'\n---\n\n# Bad\n";
const GOOD = "---\ntitle: 'Good'\nsummary: 'Phillip''s'\n---\n\n# Good\n";
const BAD_PATH = '.aidd/diary/2026/06/12.md';

let db: WebDatabase;
let commands: DbCommands;

beforeEach(() => {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	({ commands, db } = wrapWebDatabase(sqlite));
});

afterEach(() => {
	setSystemTime();
});

async function projectWith(name: string, files: Record<string, string>): Promise<string> {
	const dir = join(await testTempDir(`diary-diagnostics-${name}`), name);
	const month = join(dir, '.aidd', 'diary', '2026', '06');
	await mkdir(month, { recursive: true });
	for (const [day, body] of Object.entries(files)) await writeFile(join(month, day), body);
	return dir;
}

function serviceOver(projects: { current: string[] }): DiaryService {
	const projectService = {
		listProjectListings: async () => ({
			projects: projects.current.map((path) => ({
				summary: { name: path.split(/[/\\]/).pop() ?? path, path },
			})),
			skippedRoots: [],
		}),
		resolveProjectPath: async (path: string) => {
			if (projects.current.includes(path)) return path;
			throw new Error('Path is outside the configured allowed roots');
		},
	} as unknown as ProjectService;
	return new DiaryService({ commands, db, projectService, rootDir: tmpdir() });
}

describe('DiaryService diagnostics', () => {
	test('a bad entry is named with its reason while the valid one lists', async () => {
		const project = await projectWith('alpha', { '12.md': BAD, '13.md': GOOD });
		const service = serviceOver({ current: [project] });

		const page = await service.listEntriesPage({ projectPath: project });

		expect(page.items.map((item) => item.title)).toEqual(['Good']);
		expect(page.skipped).toEqual([
			{
				kind: 'file',
				path: BAD_PATH,
				project: 'alpha',
				reason: expect.stringContaining('invalid YAML frontmatter'),
			},
		]);
	});

	test('reads inside the TTL keep the snapshot, and a repaired file clears after it', async () => {
		const project = await projectWith('beta', { '12.md': BAD, '13.md': GOOD });
		const service = serviceOver({ current: [project] });
		const start = Date.now();
		setSystemTime(start);
		await service.listEntriesPage({ projectPath: project });
		await writeFile(join(project, BAD_PATH), GOOD.replace('Good', 'Fixed'));

		expect((await service.listEntriesPage({ projectPath: project })).skipped).toHaveLength(1);

		setSystemTime(start + RECONCILE_TTL_MS + 1);
		const refreshed = await service.listEntriesPage({ projectPath: project });
		expect(refreshed.skipped).toEqual([]);
		expect(refreshed.items).toHaveLength(2);
	});

	test('overlapping reads share one scan and see the same diagnostics', async () => {
		const project = await projectWith('gamma', { '12.md': BAD });
		const service = serviceOver({ current: [project] });

		const [first, second] = await Promise.all([
			service.listEntriesPage({ projectPath: project }),
			service.listEntriesPage({ projectPath: project }),
		]);

		expect(first.skipped).toHaveLength(1);
		expect(second.skipped).toEqual(first.skipped);
	});

	test('a project path outside the allowed roots gets no diagnostics', async () => {
		const project = await projectWith('delta', { '12.md': BAD });
		const service = serviceOver({ current: [project] });

		expect(
			await service.listEntriesPage({ projectPath: join(project, '..', 'elsewhere') }),
		).toEqual({ items: [], nextCursor: null, skipped: [] });
	});

	test('the all-projects view tells two projects apart and drops one that left the roots', async () => {
		const one = await projectWith('one', { '12.md': BAD });
		const two = await projectWith('two', { '12.md': BAD });
		const projects = { current: [one, two] };
		const service = serviceOver(projects);
		const start = Date.now();
		setSystemTime(start);

		const both = await service.listEntriesPage();
		expect(both.skipped.map(({ path, project }) => `${project} ${path}`).sort()).toEqual([
			`one ${BAD_PATH}`,
			`two ${BAD_PATH}`,
		]);

		projects.current = [one];
		setSystemTime(start + RECONCILE_TTL_MS + 1);
		const after = await service.listEntriesPage();
		expect(after.skipped.map(({ project }) => project)).toEqual(['one']);
	});

	test('the entries route carries the diagnostics from the service', async () => {
		const project = await projectWith('epsilon', { '12.md': BAD, '13.md': GOOD });
		const app = createDiaryRoutes({
			diaryService: serviceOver({ current: [project] }),
		} as unknown as WebContext);

		const response = await app.handle(
			new Request(
				`http://localhost/api/v1/diary/entries?projectPath=${encodeURIComponent(project)}`,
			),
		);

		const body = (await response.json()) as { entries: unknown[]; skipped: unknown[] };
		expect(body.entries).toHaveLength(1);
		expect(body.skipped).toEqual([
			{
				kind: 'file',
				path: BAD_PATH,
				project: 'epsilon',
				reason: expect.stringContaining('invalid YAML'),
			},
		]);
	});

	test('a project that leaves the roots drops out at once, inside the TTL', async () => {
		const one = await projectWith('zeta', { '12.md': BAD });
		const two = await projectWith('eta', { '12.md': BAD });
		const projects = { current: [one, two] };
		const service = serviceOver(projects);
		setSystemTime(Date.now());
		expect((await service.listEntriesPage()).skipped).toHaveLength(2);

		projects.current = [one];

		expect((await service.listEntriesPage()).skipped.map(({ project }) => project)).toEqual([
			'zeta',
		]);
	});

	test('a project whose diary folder cannot be read is one folder row, and the others still list', async () => {
		const good = await projectWith('theta', { '13.md': GOOD });
		const broken = join(await testTempDir('diary-diagnostics-iota'), 'iota');
		await mkdir(join(broken, '.aidd'), { recursive: true });
		await writeFile(join(broken, '.aidd', 'diary'), 'a file where the folder should be\n');
		const service = serviceOver({ current: [broken, good] });

		const page = await service.listEntriesPage();

		expect(page.items.map((item) => item.title)).toEqual(['Good']);
		expect(page.skipped).toEqual([
			{ kind: 'folder', path: '.aidd/diary/', project: 'iota', reason: expect.any(String) },
		]);
	});
});
