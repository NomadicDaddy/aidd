import { describe, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import { isProcessAlive, killProcessTree } from '../../shared/src/lib/processTree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// A shell step was done when the shell exited, so a detached child it started kept writing after
// the metadata-only step had passed its write-boundary check (audit GIT-DESTRUCTIVE-SAFETY
// 1793588552). Each case uses a disposable folder, and any fixture child still running at the end
// is stopped before the folder is removed.

const SESSION = 'quiescence';
const bunPath = process.execPath.replaceAll('\\', '/');

function runner(
	dir: string,
	guard?: ConstructorParameters<typeof ShellCommandRunner>[0]['descendantGuard'],
) {
	return new ShellCommandRunner({
		activeShellProcesses: new Map(),
		...(guard === undefined ? {} : { descendantGuard: guard }),
		getAllowedRoots: () => [dir],
	});
}

async function withFolder(run: (dir: string) => Promise<void>): Promise<void> {
	const dir = await testTempDir('aidd-shell-quiescence-');
	try {
		await run(dir);
	} finally {
		await removeTempTree(dir);
	}
}

describe('a shell step ends only when nothing it started is running', () => {
	test('an ordinary command still completes', async () => {
		await withFolder(async (dir) => {
			const result = await runner(dir).run('echo foreground-done', dir, SESSION);
			expect(result.ok).toBe(true);
			expect(result.outputSummary).toContain('foreground-done');
		});
	});

	test('a detached child that writes after a delay is stopped before it can write', async () => {
		await withFolder(async (dir) => {
			const late = join(dir, 'late.txt').replaceAll('\\', '/');
			const script = join(dir, 'spawn.ts');
			writeFileSync(
				script,
				[
					`const child = Bun.spawn([${JSON.stringify(bunPath)}, '-e', ${JSON.stringify(
						`await Bun.sleep(1500); await Bun.write(${JSON.stringify(late)}, 'late');`,
					)}], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });`,
					'child.unref();',
					"console.log('spawned', child.pid);",
				].join('\n'),
			);
			const result = await runner(dir).run(`"${bunPath}" spawn.ts`, dir, SESSION);
			const pid = Number(/spawned (\d+)/.exec(result.outputSummary ?? '')?.[1]);
			try {
				expect(result.ok).toBe(true);
				expect(result.outputSummary).toContain('aidd stopped');
				await Bun.sleep(2_500);
				expect(existsSync(late)).toBe(false);
			} finally {
				if (Number.isInteger(pid) && isProcessAlive(pid)) await killProcessTree(pid);
			}
		});
	});

	test('a tree that cannot be checked fails the step instead of completing it', async () => {
		await withFolder(async (dir) => {
			const result = await runner(dir, () => ({
				attach: () => {},
				settle: async () => ({ error: 'could not read the process table' }),
			})).run('echo looks-fine', dir, SESSION);
			expect(result.ok).toBe(false);
			expect(result.errorMessage).toContain('could not be confirmed finished');
		});
	});
});
