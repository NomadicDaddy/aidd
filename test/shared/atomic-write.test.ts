import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fsPromises from 'node:fs/promises';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { replaceFile } from '../../cli/src/metadata/staged-reference-exclude.ts';
import { writeFileAtomic } from '../../shared/src/lib/atomicWrite.ts';
import { writeClaim } from '../../shared/src/metadata/feature-lease-claims.ts';
import { nothingCreated, stageChanges } from '../../shared/src/metadata/records/staging.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';

// roadmap.json and feature.json were rewritten in place: truncated, then written. A reader in that
// window (the web panel, the roadmap gate, a concurrent run) parsed an empty or partial file, and a
// write cut short by a crash left one behind for good.

const roots: string[] = [];

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => removeTempTree(root)));
});

async function tempRoot(): Promise<string> {
	const root = await testTempDir('aidd-atomic-write-');
	roots.push(root);
	return root;
}

describe('atomic metadata writes', () => {
	test('a reader never sees a torn roadmap while it is rewritten', async () => {
		const root = await tempRoot();
		await mkdir(join(root, '.aidd'), { recursive: true });
		const store = new FileAiddStore(root);
		const small = { features: {}, milestones: { MVP: {} } };
		const large = {
			features: Object.fromEntries(
				Array.from({ length: 3000 }, (_, i) => [`feature-${i}`, { milestone: 'MVP' }]),
			),
			milestones: { MVP: {} },
		};
		await store.writeRoadmap(large);
		const path = join(root, '.aidd', 'roadmap.json');
		let writing = true;
		let reads = 0;
		const torn: string[] = [];
		// The reader yields between reads, as the panel and the gates do. One that never let go of the
		// file would hold off every rename on Windows until the writer gave up and failed the write.
		const reader = (async () => {
			while (writing) {
				const raw = await readFile(path, 'utf8');
				reads += 1;
				try {
					JSON.parse(raw);
				} catch {
					torn.push(raw.slice(0, 40));
				}
				await Bun.sleep(1);
			}
		})();
		try {
			for (let i = 0; i < 100; i++) await store.writeRoadmap(i % 2 === 0 ? small : large);
		} finally {
			writing = false;
			await reader;
		}

		expect(reads).toBeGreaterThan(0);
		expect(torn).toEqual([]);
	});

	// A power-off on 2026-12-30 left a run's heartbeat with its full size and only null bytes: Windows
	// had kept the rename and lost the content, which was never flushed.
	test('a file and a lease claim are flushed to the disk before the rename', async () => {
		const root = await tempRoot();
		const write = spyOn(fsPromises, 'writeFile');
		let options: unknown[];
		try {
			await writeFileAtomic(join(root, 'run.json'), '{}\n');
			await writeClaim(root, { acquiredAt: '', featureId: 'a', pid: 1, runId: 'run_1' });
			options = write.mock.calls.map((call) => call[2]);
		} finally {
			write.mockRestore();
		}

		expect(options).toEqual([{ flush: true }, { flag: 'wx', flush: true }]);
	});

	test('the old file stays until the flushed write is done, and also when it fails', async () => {
		const root = await tempRoot();
		const target = join(root, 'run.json');
		await writeFile(target, 'old');
		const realWrite = fsPromises.writeFile;
		const held = Promise.withResolvers<undefined>();
		const written = Promise.withResolvers<undefined>();
		const rename = spyOn(fsPromises, 'rename');
		const write = spyOn(fsPromises, 'writeFile').mockImplementation(async (...args) => {
			await realWrite(...args);
			written.resolve(undefined);
			await held.promise;
		});
		try {
			const refused = expect(writeFileAtomic(target, 'new')).rejects.toThrow('flush failed');
			await written.promise;
			expect(rename).not.toHaveBeenCalled();
			held.reject(new Error('flush failed'));
			await refused;
			expect(rename).not.toHaveBeenCalled();
		} finally {
			write.mockRestore();
			rename.mockRestore();
		}

		expect(await readFile(target, 'utf8')).toBe('old');
		expect(await readdir(root)).toEqual(['run.json']);
	});

	// Roger #127161: its temp file is named by the process, so one left behind would stop every retry.
	test("git's exclude file keeps its content when the flush fails, and a retry works", async () => {
		const root = await tempRoot();
		const target = join(root, 'exclude');
		await writeFile(target, 'old');
		const realOpen = fsPromises.open;
		const open = spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
			const handle = await realOpen(...args);
			handle.sync = () => Promise.reject(new Error('flush failed'));
			return handle;
		});
		try {
			await expect(replaceFile(target, 'new')).rejects.toThrow('flush failed');
		} finally {
			open.mockRestore();
		}
		expect(await readFile(target, 'utf8')).toBe('old');
		expect(await readdir(root)).toEqual(['exclude']);

		await replaceFile(target, 'new');
		expect(await readFile(target, 'utf8')).toBe('new');
		expect(await readdir(root)).toEqual(['exclude']);
	});

	test('a staged record change is flushed to the disk before it is published', async () => {
		const root = await tempRoot();
		const steps: string[] = [];
		await stageChanges(
			join(root, '.aidd'),
			[{ after: '{}\n', before: null, path: 'features/a/feature.json' }],
			nothingCreated(),
			async (handle, content) => {
				const sync = handle.sync.bind(handle);
				handle.sync = async () => {
					steps.push('flushed');
					await sync();
				};
				await handle.writeFile(content);
				steps.push('written');
			},
		);

		expect(steps).toEqual(['written', 'flushed']);
	});

	test('a write that cannot land leaves no temp file behind', async () => {
		const root = await tempRoot();
		// A directory where the file should go makes the final rename fail.
		const target = join(root, 'occupied');
		await mkdir(target);

		await expect(writeFileAtomic(target, 'content')).rejects.toThrow();
		expect(await readdir(root)).toEqual(['occupied']);
	});

	// Windows can hold a target past every retry. Writing it in place then would reopen the very
	// truncate-then-write window the temp file closes, so the write fails and the old file stays.
	test('a target held past every retry keeps its old content and fails the write', async () => {
		const root = await tempRoot();
		const target = join(root, 'roadmap.json');
		await writeFile(target, '{"old":true}\n');
		const held = Object.assign(new Error('EPERM: operation not permitted, rename'), {
			code: 'EPERM',
		});
		const rename = spyOn(fsPromises, 'rename').mockImplementation(() => Promise.reject(held));
		try {
			await expect(writeFileAtomic(target, '{"new":true}\n')).rejects.toThrow('EPERM');
			expect(rename.mock.calls.length).toBeGreaterThan(1);
		} finally {
			rename.mockRestore();
		}

		expect(await readFile(target, 'utf8')).toBe('{"old":true}\n');
		expect(await readdir(root)).toEqual(['roadmap.json']);
	}, 10_000);
});
