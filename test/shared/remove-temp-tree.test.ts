import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

const HELPER = join(import.meta.dir, '../../shared/src/lib/remove-temp-tree.ts');

// In a process of its own, whose working folder is a throwaway one: Bun 1.4.5 on Windows empties
// that folder for an empty path, and Linux does for '.'.
for (const path of ['', '.', './'])
	test(`${JSON.stringify(path)} never empties the working folder`, async () => {
		const base = await testTempDir('remove-temp-tree-');
		const cwd = join(base, 'cwd');
		mkdirSync(join(cwd, 'sub'), { recursive: true });
		writeFileSync(join(cwd, 'kept.txt'), 'kept');
		writeFileSync(
			join(base, 'case.ts'),
			`import { removeTempTree } from ${JSON.stringify(HELPER)};\nawait removeTempTree(${JSON.stringify(path)});\n`,
		);
		const run = Bun.spawnSync([process.execPath, join(base, 'case.ts')], {
			cwd,
			stderr: 'pipe',
			windowsHide: true,
		});
		expect(existsSync(join(cwd, 'kept.txt'))).toBe(true);
		expect(existsSync(join(cwd, 'sub'))).toBe(true);
		expect(run.exitCode).toBe(1);
		expect(run.stderr.toString()).toContain('Refusing to delete the working folder');
	});

test('a tree named by its full path goes, and one that is already gone is no error', async () => {
	const tree = await testTempDir('remove-temp-tree-');
	writeFileSync(join(tree, 'a.txt'), 'a');
	await removeTempTree(tree);
	expect(existsSync(tree)).toBe(false);
	await removeTempTree(tree);
});
