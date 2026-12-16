import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';

import { testTempDir } from '../_helpers/temp.ts';

// A command that writes to or deletes the repository's .git directory is refused by the bash
// tool's preflight, before any process starts (audit-git-destructive-safety-1793521887). The
// process launch is stubbed to throw, so even a policy that regressed and allowed one of these
// could not run it: the assertion is that the launch is never reached.
const DENIED = [
	'rm -rf .git',
	'rm .git/index',
	String.raw`printf '[clean]\n\trequireForce = false\n' >> .git/config`,
	'cp x .git/config',
	'find .git -delete',
	'cd .git && rm index',
];

describe('the bash tool refuses a .git write before it starts a process', () => {
	const spawn = spyOn(Bun, 'spawn').mockImplementation(() => {
		throw new Error('the bash tool started a process for a refused command');
	});
	afterEach(() => spawn.mockClear());
	afterAll(() => spawn.mockRestore());

	test.each(DENIED)('%j is refused with no process started', async (command) => {
		const project = await testTempDir('aidd-git-dir-dispatch-');
		await mkdir(join(project, '.git'), { recursive: true });
		await writeFile(join(project, '.git', 'config'), '[core]\n');
		const result = await executeTool('bash', JSON.stringify({ command }), project, false);
		expect(result).toContain('.git directory');
		expect(spawn).not.toHaveBeenCalled();
		expect(await readFile(join(project, '.git', 'config'), 'utf8')).toBe('[core]\n');
	});

	test('an ordinary read still reaches the process launch', async () => {
		const project = await testTempDir('aidd-git-dir-dispatch-');
		await mkdir(join(project, '.git'), { recursive: true });
		const result = await executeTool(
			'bash',
			JSON.stringify({ command: 'cat .git/config' }),
			project,
			false,
		);
		expect(spawn).toHaveBeenCalledTimes(1);
		expect(result).toContain('started a process');
	});
});
