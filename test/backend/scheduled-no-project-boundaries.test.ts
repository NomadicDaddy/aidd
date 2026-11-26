import * as fs from 'node:fs';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { canonicalProjectPath } from '../../backend/src/paths.ts';
import { scheduledNoProjectPath } from '../../backend/src/services/scheduled/noProjectDir.ts';
import {
	ensureDirectorRepository,
	ensureOwnRepository,
} from '../../backend/src/services/scheduled/noProjectRepository.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// remediation-20261123-no-project-runs-reach-aidds-own-repository, Roger #65807 and Morticia
// #65817: a refusal comes before any change on disk. A link is checked before anything is made at
// its path, and only a confirmed missing entry may be created; one that cannot be inspected is
// refused, never read or written.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A data directory and the no-project directory in it, made its own repository. */
async function ownRepository(): Promise<{ dataDir: string; dir: string; temp: string }> {
	const temp = await testTempDir('aidd-no-project-bounds-');
	cleanups.push(() => removeTempTree(temp));
	const dataDir = join(temp, 'data');
	const dir = scheduledNoProjectPath(dataDir);
	await mkdir(dir, { recursive: true });
	const own = canonicalProjectPath(dir);
	await ensureOwnRepository(own);
	return { dataDir, dir: own, temp };
}

describe('the no-project repository checks before it changes anything', () => {
	test('a dangling director junction is refused and its target is never made', async () => {
		const { dataDir, temp } = await ownRepository();
		const missing = join(temp, 'not-made');
		await symlink(missing, join(dataDir, 'director'), 'junction');
		await expect(ensureDirectorRepository(dataDir, join(dataDir, 'director'))).rejects.toThrow(
			'through a link',
		);
		expect(existsSync(missing)).toBe(false);
	});

	test('a dangling .git/info junction is refused and its target is never made', async () => {
		const { dir, temp } = await ownRepository();
		const missing = join(temp, 'info-not-made');
		await rm(join(dir, '.git', 'info'), { force: true, recursive: true });
		await symlink(missing, join(dir, '.git', 'info'), 'junction');
		await expect(ensureOwnRepository(dir)).rejects.toThrow('outside its own .git');
		expect(existsSync(missing)).toBe(false);
	});

	test('an exclude file that cannot be inspected is refused and never opened', async () => {
		const { dir } = await ownRepository();
		const exclude = join(dir, '.git', 'info', 'exclude');
		const before = await readFile(exclude, 'utf8');
		const lstat = fs.lstatSync;
		const denied = spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike) => {
			if (String(path) === exclude) {
				throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
			}
			return lstat(path);
		}) as typeof fs.lstatSync);
		try {
			await expect(ensureOwnRepository(dir)).rejects.toThrow(
				'exclude file that is not its own',
			);
		} finally {
			denied.mockRestore();
		}
		expect(await readFile(exclude, 'utf8')).toBe(before);
	});

	test('a .git/info that cannot be inspected is refused before anything is made', async () => {
		const { dir } = await ownRepository();
		const info = join(dir, '.git', 'info');
		await rm(info, { force: true, recursive: true });
		const lstat = fs.lstatSync;
		const denied = spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike) => {
			if (String(path) === info) {
				throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
			}
			return lstat(path);
		}) as typeof fs.lstatSync);
		try {
			await expect(ensureOwnRepository(dir)).rejects.toThrow('cannot be inspected');
		} finally {
			denied.mockRestore();
		}
		expect(existsSync(info)).toBe(false);
	});
});
