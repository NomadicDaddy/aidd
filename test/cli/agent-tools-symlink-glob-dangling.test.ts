import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';
import { checkBashWorkspacePolicy } from 'aidd-shared/agent/tools/shell-policy';
import { checkArgumentContainment } from 'aidd-shared/agent/tools/shell-policy-args';
import { MAX_GLOB_MATCHES } from 'aidd-shared/agent/tools/shell-policy-glob';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The symlink boundary used to judge only paths that exist. A dangling link does not exist, so
// the walk skipped it and judged its parent, and a write through it landed wherever it pointed.
// A glob such as `lin*` never exists either, so the walk stopped at the root and bash expanded
// it into a link that leaves. Both escapes are pinned here, with the ordinary commands that must
// keep working beside them.

interface Fixture {
	outside: string;
	workspace: string;
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const workspace = await testTempDir('aidd-symlink-glob-');
	const outside = join(workspace, '..', `${String(Date.now())}-aidd-symlink-glob-outside`);
	await Bun.write(join(outside, 'sentinel.txt'), 'OUTSIDE-SENTINEL');
	await Bun.write(join(workspace, 'src', 'a.txt'), 'inside');
	try {
		await symlink(outside, join(workspace, 'link'), 'junction');
		await run({ outside, workspace });
	} finally {
		await removeTempTree(outside).catch(() => {});
		await removeTempTree(workspace).catch(() => {});
	}
}

/** File symlinks need Developer Mode or elevation on Windows; report and skip where they can't be made. */
async function fileLink(target: string, path: string): Promise<boolean> {
	try {
		await symlink(target, path, 'file');
		return true;
	} catch (error) {
		console.warn(`file symlinks unavailable, case skipped: ${(error as Error).message}`);
		return false;
	}
}

async function bash(command: string, workspace: string): Promise<string> {
	return executeTool('bash', JSON.stringify({ command }), workspace);
}

describe('dangling links are judged by where they point', () => {
	test('write_file through a dangling link to an outside file is denied and writes nothing', async () => {
		await withFixture(async ({ outside, workspace }) => {
			if (!(await fileLink(join(outside, 'planted.txt'), join(workspace, 'd1')))) return;
			const result = await executeTool(
				'write_file',
				JSON.stringify({ content: 'x', path: 'd1' }),
				workspace,
			);
			expect(result).toContain('escapes working directory via symlink');
			expect(existsSync(join(outside, 'planted.txt'))).toBe(false);
		});
	});

	test('a bash redirect into a dangling link to an outside file is denied and writes nothing', async () => {
		await withFixture(async ({ outside, workspace }) => {
			if (!(await fileLink(join(outside, 'planted.txt'), join(workspace, 'd2')))) return;
			const result = await bash('echo pwn > d2', workspace);
			expect(result).toContain('outside workspace');
			expect(result).not.toContain('[exit code:');
			expect(existsSync(join(outside, 'planted.txt'))).toBe(false);
		});
	});

	test('a dangling link to a new file inside the workspace can still be written', async () => {
		await withFixture(async ({ workspace }) => {
			if (!(await fileLink(join(workspace, 'src', 'new.txt'), join(workspace, 'inner'))))
				return;
			const result = await executeTool(
				'write_file',
				JSON.stringify({ content: 'x', path: 'inner' }),
				workspace,
			);
			expect(result).not.toContain('ERROR');
			expect(await Bun.file(join(workspace, 'src', 'new.txt')).text()).toBe('x');
		});
	});
});

describe('glob arguments are judged by what they match', () => {
	test('a glob that matches an escaping link is denied and does not run', async () => {
		await withFixture(async ({ workspace }) => {
			for (const command of [
				'cat lin*/sentinel.txt',
				'cat l?nk/sentinel.txt',
				'cat [l]ink/sentinel.txt',
				'cd lin*; cat sentinel.txt',
			]) {
				const result = await bash(command, workspace);
				expect(result).toContain('outside workspace');
				expect(result).not.toContain('OUTSIDE-SENTINEL');
				expect(result).not.toContain('[exit code:');
			}
		});
	});

	test('globs over ordinary workspace files and links that stay inside still run', async () => {
		await withFixture(async ({ workspace }) => {
			await symlink(join(workspace, 'src'), join(workspace, 'src_link'), 'junction');
			for (const command of ['ls src/*', 'cat src_l*/a.txt', 'cat src/?.txt']) {
				const result = await bash(command, workspace);
				expect(result).toContain('[exit code: 0]');
			}
			const write = await executeTool(
				'write_file',
				JSON.stringify({ content: 'new', path: 'src/fresh.txt' }),
				workspace,
			);
			expect(write).not.toContain('ERROR');
		});
	});

	test('a glob matching more paths than the cap is refused rather than judged partly', async () => {
		await withFixture(async ({ workspace }) => {
			const many = join(workspace, 'many');
			await mkdir(many);
			for (let i = 0; i <= MAX_GLOB_MATCHES; i += 1) {
				writeFileSync(join(many, `f${String(i)}.txt`), '');
			}
			expect(readdirSync(many)).toHaveLength(MAX_GLOB_MATCHES + 1);
			const denial = checkBashWorkspacePolicy('cat many/*', workspace);
			expect(denial).toContain(`more than ${String(MAX_GLOB_MATCHES)} paths`);
		});
	});
});

// Bash resolves a relative path after `cd` in the folder it moved to, but the policy judged it
// from the root, where `hop` doesn't exist: `cd sub && cat hop/x` read through `sub/hop` while
// `cat sub/hop/x` was refused (Morticia, reviewing d2609985). The link is named apart from the
// fixture's root-level `link`, which would otherwise be denied from the root by accident.
describe('paths after a cd are judged from the folder it moves to', () => {
	test('a link inside the cd folder is denied, by name, by glob and as a redirect', async () => {
		await withFixture(async ({ outside, workspace }) => {
			await mkdir(join(workspace, 'sub'));
			await symlink(outside, join(workspace, 'sub', 'hop'), 'junction');
			// Folders named like options: `-P` after `--` (Roger #44732), and `+1`, which `cd` treats
			// as an ordinary name (Morticia #44741).
			for (const name of ['-P', '+1']) {
				await mkdir(join(workspace, name));
				await symlink(outside, join(workspace, name, 'hop'), 'junction');
			}
			for (const command of [
				'cd sub && cat hop/sentinel.txt',
				'cd sub && cat ho*/sentinel.txt',
				'pushd sub && cat hop/sentinel.txt',
				'cd sub; echo x > hop/planted.txt',
				// Options before the operand still move into sub (Roger 5Q-1, #44706).
				'cd -P sub && cat hop/sentinel.txt',
				'cd -L -- sub && cat hop/sentinel.txt',
				'cd -- -P && cat hop/sentinel.txt',
				'cd +1 && cat hop/sentinel.txt',
				'cd -- +1 && cat hop/sentinel.txt',
				// Bash drops a backslash inside a word (Roger #44825, Morticia #44828).
				'c\\d sub && cat hop/sentinel.txt',
				'builtin c\\d sub && cat hop/sentinel.txt',
				'cd s\\ub && cat hop/sentinel.txt',
			]) {
				const result = await bash(command, workspace);
				expect(result).toContain('outside workspace');
				expect(result).not.toContain('OUTSIDE-SENTINEL');
				expect(result).not.toContain('[exit code:');
			}
			expect(existsSync(join(outside, 'planted.txt'))).toBe(false);
			// The argument check covers these on its own, whatever runs before it.
			expect(
				checkArgumentContainment('cd -- -P && cat hop/sentinel.txt', workspace),
			).toContain('via a symlink');
			// The cd check itself reads the operand after an option, not the option.
			expect(checkBashWorkspacePolicy('cd -P .. && ls', workspace)).toContain(
				"'cd' would escape workspace",
			);
		});
	});

	// Bash keeps a backslash inside single quotes, or one it escaped, so the folder entered is the
	// one the backslash names: `s/ub` under Git Bash on Windows, a folder named `s\ub` on Unix. The
	// workspace has no `sub`, so only that reading can find the link (Roger #44864).
	// A path argument has the same two readings: bash drops a mid-word backslash, so `cat sub/h\op/x`
	// reads `sub/hop/x`, which the link check never saw (Morticia #44869).
	test('a backslash inside a path argument does not hide a link', async () => {
		await withFixture(async ({ outside, workspace }) => {
			await mkdir(join(workspace, 'sub'));
			await symlink(outside, join(workspace, 'sub', 'hop'), 'junction');
			for (const command of [
				'cat sub/h\\op/sentinel.txt',
				'cat s\\ub/hop/sentinel.txt',
				'cd sub && cat h\\op/sentinel.txt',
			]) {
				const result = await bash(command, workspace);
				expect(result).toContain('outside workspace');
				expect(result).not.toContain('OUTSIDE-SENTINEL');
				expect(result).not.toContain('[exit code:');
			}
			for (const command of ['cat src/a.txt', 'cat sr\\c/a.txt']) {
				expect(await bash(command, workspace)).toContain('[exit code: 0]');
			}
		});
	});

	// Each `cd a\b` reads two ways, so readings double with every cd; dropping the excess once let
	// the folder bash enters go unjudged at five cds (Morticia #44878). Past the cap it's refused.
	test('too many ambiguous cd readings refuse the command instead of dropping some', async () => {
		await withFixture(async ({ outside, workspace }) => {
			const deep = (n: number) => join(workspace, ...Array.from({ length: n }, () => 'ab'));
			for (const n of [4, 5]) {
				await mkdir(deep(n), { recursive: true });
				await symlink(outside, join(deep(n), `hop${String(n)}`), 'junction');
			}
			const cds = (n: number) => Array.from({ length: n }, () => 'cd a\\b').join(' && ');
			const four = await bash(`${cds(4)} && cat hop4/sentinel.txt`, workspace);
			expect(four).toContain('via a symlink');
			const five = await bash(`${cds(5)} && cat hop5/sentinel.txt`, workspace);
			expect(five).toContain('too many to bound');
			for (const result of [four, five]) {
				expect(result).not.toContain('OUTSIDE-SENTINEL');
				expect(result).not.toContain('[exit code:');
			}
		});
	});

	// The fixture is the folder the host's bash enters: join reads `s\ub` as `s/ub` on Windows and
	// as one folder named `s\ub` on Linux, where a fixture of `s/ub` left bash nothing to enter.
	test('a kept backslash in the cd target is judged as written', async () => {
		await withFixture(async ({ outside, workspace }) => {
			await mkdir(join(workspace, 's\\ub'), { recursive: true });
			await symlink(outside, join(workspace, 's\\ub', 'hop'), 'junction');
			for (const command of [
				"cd 's\\ub' && cat hop/sentinel.txt",
				'cd s\\\\ub && cat hop/sentinel.txt',
			]) {
				const result = await bash(command, workspace);
				expect(result).toContain('outside workspace');
				expect(result).not.toContain('OUTSIDE-SENTINEL');
				expect(result).not.toContain('[exit code:');
			}
		});
	});

	test('ordinary commands after a cd still run', async () => {
		await withFixture(async ({ workspace }) => {
			await Bun.write(join(workspace, 'sub', 'a.txt'), 'in sub');
			await mkdir(join(workspace, '-P'));
			for (const command of [
				'cd sub && ls',
				'cd -P sub && ls',
				// A dash-named folder after `--` has a target; it is not a cd to the home folder.
				'cd -- -P && ls',
				'cd src && cat a.txt',
				'(cd sub) && cat sub/a.txt',
			]) {
				expect(await bash(command, workspace)).toContain('[exit code: 0]');
			}
		});
	});
});
