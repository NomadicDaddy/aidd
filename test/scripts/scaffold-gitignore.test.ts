import { afterEach, describe, expect, test } from 'bun:test';
import { copyFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

const ROOT = resolve(import.meta.dir, '..', '..');
const roots: string[] = [];

afterEach(async () => {
	const pending = roots.splice(0);
	for (let i = 0; i < pending.length; i++) await removeTempTree(pending[i] as string);
});

function git(cwd: string, args: string[]): { code: null | number; stdout: string } {
	const result = Bun.spawnSync(['git', ...args], {
		cwd,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return { code: result.exitCode, stdout: result.stdout.toString().trim() };
}

describe('the scaffold .gitignore keeps every .env variant out but the example', () => {
	test('a fresh project stages .env.example and never .env or .env.local', async () => {
		const project = await testTempDir('aidd-scaffold-gitignore-');
		roots.push(project);
		expect(git(project, ['init', '-q']).code).toBe(0);
		await copyFile(join(ROOT, 'scaffolding', '.gitignore'), join(project, '.gitignore'));
		for (const name of ['.env', '.env.local', '.env.production', '.env.example']) {
			await writeFile(join(project, name), 'KEY=value\n');
		}

		expect(git(project, ['add', '--all']).code).toBe(0);
		const staged = git(project, ['diff', '--cached', '--name-only']).stdout.split('\n');

		expect(staged).toContain('.env.example');
		expect(staged).not.toContain('.env');
		expect(staged).not.toContain('.env.local');
		expect(staged).not.toContain('.env.production');
	});
});
