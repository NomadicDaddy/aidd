import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, type Stats } from 'node:fs';
import { lstat, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	addExpiredOccurrence,
	ALL_KINDS,
	directorRetentionFixture,
	old,
	removeFixtureRoots,
	sweepDirector,
} from './_helpers/director-retention-fixture.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

const none = { chatSessions: 0, cycleFiles: 0, cycles: 0, scheduledExecutions: 0 };
const failure = (code: string): Error => Object.assign(new Error(`${code}: simulated`), { code });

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

		expect(await sweepDirector(f, { removeFile: flaky })).toEqual({
			...none,
			cycleFiles: 1,
			cycles: 1,
		});
		expect(f.one('SELECT id FROM director_cycles WHERE id = ?', 'stuck')).toEqual({
			id: 'stuck',
		});
		for (const kind of ALL_KINDS)
			expect(existsSync(join(f.dataDir, 'director', `stuck${kind}`))).toBe(true);
		expect(await sweepDirector(f, { removeFile: flaky })).toEqual({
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

	test('an unreadable cycle file keeps only its own cycle, and the sweep carries on', async () => {
		const f = await directorRetentionFixture();
		f.cycle('locked', 'completed', old);
		f.cycle('free', 'completed', old);
		await f.files('locked', ['-output.json']);
		await f.files('free', ['-output.json']);
		addExpiredOccurrence(f, 'occ');
		const inspect = async (path: string): Promise<Stats> => {
			if (path.endsWith('locked-output.json')) throw failure('EACCES');
			return await lstat(path);
		};

		expect(await sweepDirector(f, { inspect })).toEqual({
			...none,
			cycleFiles: 1,
			cycles: 1,
			scheduledExecutions: 1,
		});
		expect(f.one('SELECT id FROM director_cycles WHERE id = ?', 'locked')).toEqual({
			id: 'locked',
		});
		expect(existsSync(join(f.dataDir, 'director', 'locked-output.json'))).toBe(true);
		f.sqlite.close();
	});

	test('a director folder that cannot be inspected or listed keeps every cycle, and the sweep carries on', async () => {
		const fail = async (): Promise<never> => {
			throw failure('EIO');
		};
		for (const overrides of [{ inspect: fail }, { list: fail }]) {
			const f = await directorRetentionFixture();
			f.cycle('kept', 'completed', old);
			await f.files('kept', ['-output.json']);
			addExpiredOccurrence(f, 'occ');

			expect(await sweepDirector(f, overrides)).toEqual({ ...none, scheduledExecutions: 1 });
			expect(f.one('SELECT id FROM director_cycles WHERE id = ?', 'kept')).toEqual({
				id: 'kept',
			});
			expect(existsSync(join(f.dataDir, 'director', 'kept-output.json'))).toBe(true);
			f.sqlite.close();
		}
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
