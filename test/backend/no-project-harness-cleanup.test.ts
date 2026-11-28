import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTempTreeOrLeave } from '../../scripts/lib/test-temp-root.ts';
import { resolveExecutable } from '../../shared/src/lib/executables.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { runProcessesExited } from './_helpers/no-project-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// remediation-20261127-no-project-launch-cleanup-ebusy-under-full-suite-load, the plain fix
// (Steward #69697, Roger #69695, #69740): a run process the harness started that outlives
// dispose's wait fails the test, and only once the database is closed and every such process is
// gone does a tree still busy after removeTempTree's retries get left and logged instead of failing
// the test. `bun run test`'s own end-of-run removal uses the same removeTempTreeOrLeave.

const onWindows = process.platform === 'win32';
const children: ReturnType<typeof Bun.spawn>[] = [];
afterEach(async () => {
	for (const child of children.splice(0)) {
		child.kill();
		await child.exited;
	}
});

/**
 * A PowerShell child holding `file` open with read sharing only, so it can't be deleted. It writes
 * `ready` once it holds the file, and this waits for that, failing if the hold never starts. The
 * test never deletes `file` to probe the hold: a child that opened it in that gap would fail and
 * exit, and nothing would hold it (#70004).
 */
async function holdWithoutDeleteSharing(file: string, ready: string) {
	// Stop makes a failed Open end the script, so the ready file means the hold really started.
	const script = `$ErrorActionPreference = 'Stop'; $f = [IO.File]::Open('${file}', 'Open', 'Read', 'Read'); Set-Content -LiteralPath '${ready}' -Value held; Start-Sleep -Seconds 60`;
	const child = Bun.spawn(
		[resolveExecutable('pwsh'), '-NoProfile', '-NonInteractive', '-Command', script],
		{ stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true },
	);
	children.push(child);
	const until = Date.now() + 30_000;
	while (!existsSync(ready) && child.exitCode === null && Date.now() < until) await Bun.sleep(50);
	if (!existsSync(ready))
		throw new Error(
			`pwsh never held ${file} (exit ${String(child.exitCode)}, waited until the 30 s limit or its exit)`,
		);
	return child;
}

describe('the no-project harness cleanup', () => {
	test('removes a tree nothing holds', async () => {
		const dir = await testTempDir('aidd-no-project-leave-free-');
		await Bun.write(join(dir, 'a', 'b.txt'), 'x');
		expect(await removeTempTreeOrLeave(dir, 'test')).toBe(true);
		expect(existsSync(dir)).toBe(false);
	});

	test.skipIf(!onWindows)(
		'leaves and logs a tree still busy after the retries, without failing',
		async () => {
			const dir = await testTempDir('aidd-no-project-leave-held-');
			const file = join(dir, 'held.txt');
			await Bun.write(file, 'x');
			// The ready file sits beside the tree, so removing the tree doesn't depend on it.
			const ready = `${dir}.held`;
			const child = await holdWithoutDeleteSharing(file, ready);
			const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
			try {
				expect(await removeTempTreeOrLeave(dir, '[context]')).toBe(false);
				expect(existsSync(dir)).toBe(true);
				const logged = warn.mock.calls.map((call) => String(call[0]));
				expect(
					logged.some((line) => line.startsWith(`[context]: left ${dir}, still `)),
				).toBe(true);
			} finally {
				warn.mockRestore();
				child.kill();
				await child.exited;
			}
			await removeTempTree(dir);
			await rm(ready, { force: true });
		},
		60_000,
	);

	test('reports a run process still alive when the wait ends, and none once it exits', async () => {
		const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000);'], {
			stdio: ['ignore', 'ignore', 'ignore'],
			windowsHide: true,
		});
		children.push(child);
		expect(await runProcessesExited([child.pid], 200)).toEqual([child.pid]);
		child.kill();
		await child.exited;
		expect(await runProcessesExited([child.pid], 5_000)).toEqual([]);
	}, 30_000);
});
