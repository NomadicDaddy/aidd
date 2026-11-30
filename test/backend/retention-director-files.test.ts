import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	ALL_KINDS,
	directorRetentionFixture,
	old,
	removeFixtureRoots,
	sweepDirector,
} from './_helpers/director-retention-fixture.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

const none = { chatSessions: 0, cycleFiles: 0, cycles: 0, scheduledExecutions: 0 };

afterEach(removeFixtureRoots);

describe('Director retention: cycle files', () => {
	test('a failed file removal keeps that cycle for the next sweep, which finishes it', async () => {
		const f = await directorRetentionFixture();
		f.cycle('stuck', 'completed', old);
		f.cycle('other', 'completed', old);
		await f.files('stuck', ALL_KINDS);
		await f.files('other', ['-output.json']);
		let failed = false;
		const flaky = async (path: string): Promise<void> => {
			if (!failed && path.endsWith('stuck-context.json')) {
				failed = true;
				throw new Error('EBUSY: simulated');
			}
			await rm(path);
		};

		expect(await sweepDirector(f, undefined, flaky)).toEqual({
			...none,
			cycleFiles: 1,
			cycles: 1,
		});
		expect(f.one('SELECT id FROM director_cycles WHERE id = ?', 'stuck')).toEqual({
			id: 'stuck',
		});
		for (const kind of ALL_KINDS)
			expect(existsSync(join(f.dataDir, 'director', `stuck${kind}`))).toBe(true);
		expect(await sweepDirector(f, undefined, flaky)).toEqual({
			...none,
			cycleFiles: 7,
			cycles: 1,
		});
		expect(f.one('SELECT id FROM director_cycles WHERE id = ?', 'stuck')).toBeNull();
		f.sqlite.close();
	});

	test('a cycle whose files are already gone (a stop after the files) is removed', async () => {
		const f = await directorRetentionFixture();
		f.cycle('bare', 'completed', old);
		expect(await sweepDirector(f)).toEqual({ ...none, cycles: 1 });
		f.sqlite.close();
	});

	test('removes nothing through a linked director folder, and keeps its cycles', async () => {
		const f = await directorRetentionFixture();
		const outside = join(f.dataDir, '..', 'outside');
		await mkdir(outside);
		await writeFile(join(outside, 'gone-output.json'), 'x');
		await removeTempTree(join(f.dataDir, 'director'));
		const kind = process.platform === 'win32' ? 'junction' : 'dir';
		await symlink(outside, join(f.dataDir, 'director'), kind);
		f.cycle('gone', 'completed', old);

		expect(await sweepDirector(f)).toEqual(none);
		expect(existsSync(join(outside, 'gone-output.json'))).toBe(true);
		expect(f.one('SELECT id FROM director_cycles WHERE id = ?', 'gone')).toEqual({
			id: 'gone',
		});
		f.sqlite.close();
	});

	test('leaves a linked file named like a cycle file, and its target', async () => {
		const f = await directorRetentionFixture();
		const target = join(f.dataDir, '..', 'target.json');
		await writeFile(target, 'x');
		try {
			await symlink(target, join(f.dataDir, 'director', 'leaf-output.json'), 'file');
		} catch (err) {
			// Windows grants file symlinks only with Developer Mode or the privilege.
			console.log(`SKIPPED linked-leaf case: ${(err as Error).message}`);
			f.sqlite.close();
			return;
		}
		f.cycle('leaf', 'completed', old);
		await f.files('leaf', ['-context.json']);

		expect(await sweepDirector(f)).toEqual({ ...none, cycleFiles: 1, cycles: 1 });
		expect(existsSync(join(f.dataDir, 'director', 'leaf-output.json'))).toBe(true);
		expect(existsSync(target)).toBe(true);
		f.sqlite.close();
	});
});
