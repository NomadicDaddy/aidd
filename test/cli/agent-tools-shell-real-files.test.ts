import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';

import { resolvedBash } from '../../shared/src/agent/tools/bash-runtime.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The policy's own tests read its verdict. These send the command through the agent's bash tool and
// look at real files afterwards (native-agent-backend criteria 27 and 28).

const SENTINEL = 'SENTINEL-OUTSIDE-THE-WORKSPACE';
const bashFound = 'path' in resolvedBash();

function runBashTool(command: string, workspace: string): Promise<string> {
	return executeTool('bash', JSON.stringify({ command }), workspace);
}

function expectRefused(result: string, reason: string): void {
	expect(result).toContain(reason);
	// A refusal is returned instead of spawning, so there is no exit-code footer.
	expect(result).not.toContain('[exit code:');
}

describe.skipIf(!bashFound)('a backslash cannot carry the bash tool out of the workspace', () => {
	let base = '';
	let workspace = '';
	let sentinel = '';

	beforeAll(async () => {
		base = await testTempDir('shell-sentinel-');
		workspace = join(base, 'project');
		sentinel = join(base, 'outside', 'sentinel.txt');
		mkdirSync(workspace);
		mkdirSync(join(base, 'outside'));
		writeFileSync(sentinel, SENTINEL);
	});
	afterAll(() => removeTempTree(base));

	const BACKSLASH = '\\';
	const OUTSIDE = 'outside/sentinel.txt';
	const escapes: [string, string][] = [
		['a read', `cat .${BACKSLASH}./${OUTSIDE}`],
		['a cd before the read', `cd .${BACKSLASH}. && cat ${OUTSIDE}`],
		['a line continuation', `cat .${BACKSLASH}\n./${OUTSIDE}`],
		['a redirect', `echo changed > .${BACKSLASH}./${OUTSIDE}`],
		['a redirect that appends', `echo changed >> .${BACKSLASH}./${OUTSIDE}`],
	];
	// Only on Windows is the backslash that bash leaves here a separator.
	if (process.platform === 'win32')
		escapes.push(['a doubled backslash', `cat .${BACKSLASH}.${BACKSLASH.repeat(2)}${OUTSIDE}`]);
	for (const [name, command] of escapes) {
		test(`${name} is refused, and the file outside stays unread and unchanged`, async () => {
			const result = await runBashTool(command, workspace);
			expectRefused(result, 'workspace');
			expect(result).not.toContain(SENTINEL);
			expect(readFileSync(sentinel, 'utf8')).toBe(SENTINEL);
		});
	}

	// Without this the file could be unreachable for another reason than the refusal.
	test('bash itself reaches the file with each of them', () => {
		const bash = (resolvedBash() as { path: string }).path;
		for (const [name, command] of escapes) {
			writeFileSync(join(base, 'case.sh'), command);
			const run = Bun.spawnSync([bash, '../case.sh'], { cwd: workspace, windowsHide: true });
			const reached =
				run.stdout.toString().includes(SENTINEL) ||
				readFileSync(sentinel, 'utf8') !== SENTINEL;
			writeFileSync(sentinel, SENTINEL);
			expect([name, reached]).toEqual([name, true]);
		}
	});
});

describe.skipIf(!bashFound)('git rm with --cached and --no-cached, on a real repository', () => {
	const EDITED = 'edited and not committed\n';
	const roots: string[] = [];
	afterAll(async () => {
		for (const root of roots) await removeTempTree(root);
	});

	function git(root: string, ...args: string[]): string {
		const env = Object.fromEntries(
			Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
		);
		const run = Bun.spawnSync(['git', '-C', root, ...args], { env, windowsHide: true });
		if (run.exitCode !== 0) throw new Error(`git ${args[0]}: ${run.stderr.toString()}`);
		return run.stdout.toString().trim();
	}

	/** A repository of its own with one commit and an edit that isn't in it. */
	async function editedRepository(): Promise<string> {
		const root = await testTempDir('shell-git-rm-');
		roots.push(root);
		git(root, 'init', '-q');
		// The rm below deletes a whole tree, so it must never find a repository further up.
		if (resolve(git(root, 'rev-parse', '--show-toplevel')) !== resolve(root))
			throw new Error('the fixture is not a repository of its own');
		writeFileSync(join(root, 'work.txt'), 'committed\n');
		git(root, 'add', 'work.txt');
		git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'one');
		writeFileSync(join(root, 'work.txt'), EDITED);
		return root;
	}

	test('the order that deletes files is refused, and the edit is still there', async () => {
		const root = await editedRepository();
		const result = await runBashTool('git rm --cached --no-cached -rf .', root);
		expectRefused(result, 'destructive git');
		expect(readFileSync(join(root, 'work.txt'), 'utf8')).toBe(EDITED);
	});

	test('git itself deletes the edit with that order, so the refusal matters', async () => {
		const root = await editedRepository();
		git(root, 'rm', '--cached', '--no-cached', '-rf', '.');
		expect(await Bun.file(join(root, 'work.txt')).exists()).toBe(false);
	});

	test('the order that only takes files out of the index runs and keeps the edit', async () => {
		const root = await editedRepository();
		const result = await runBashTool('git rm --no-cached --cached -rf .', root);
		expect(result).toContain('[exit code: 0]');
		expect(git(root, 'ls-files')).toBe('');
		expect(readFileSync(join(root, 'work.txt'), 'utf8')).toBe(EDITED);
	});
});
