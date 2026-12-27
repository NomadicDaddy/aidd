import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { captureDescendants } from 'aidd-shared/lib/processTree';

import { holdChild, openProcess } from '../../shared/src/lib/processHold.ts';
import { stopChildTree } from '../../shared/src/lib/processStop.ts';

import { pollFor } from '../_helpers/leaky-server-fixture.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';

// a-stopped-script-runs-no-further-command, with real processes: the command a script waits for is
// stopped with it, and the script's next line must not run.
allowProcessStops();

const WINDOWS = process.platform === 'win32';
const STOPS = 50;
const AT_ONCE = 10;
/** Longer than a script needs to run its next line; a marker written later would be missed. */
const SETTLE_MS = 300;

/** Waits until the script's own command runs, so the stop meets a script that is waiting. */
async function waitForCommand(pid: number, name: RegExp): Promise<void> {
	const held = await holdChild(pid);
	held?.release();
	if (held === null) throw new Error(`the script ${String(pid)} could not be identified`);
	await pollFor(async () => {
		const below = await captureDescendants(held.identity);
		return below.some((entry) => name.test(entry.name ?? '')) ? true : undefined;
	}, 20_000);
}

function start(command: string[], cwd: string): ReturnType<typeof Bun.spawn> {
	return Bun.spawn(command, {
		cwd,
		stderr: 'ignore',
		stdin: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
}

describe('stopping a real script', () => {
	test(
		`its next line never runs in ${String(STOPS)} stops`,
		async () => {
			const dir = await testTempDir('aidd-stop-script-');
			const script = join(dir, WINDOWS ? 'script.cmd' : 'script.sh');
			const lines = WINDOWS
				? ['@ping -n 60 127.0.0.1 >nul', '@echo ran> "%~1"', '@exit /b 0']
				: ['sleep 60', 'echo ran > "$1"', 'exit 0'];
			await writeFile(script, `${lines.join(WINDOWS ? '\r\n' : '\n')}\n`);
			const shell = WINDOWS ? ['cmd.exe', '/d', '/c'] : ['sh'];

			async function stopOne(index: number): Promise<string | undefined> {
				const marker = join(dir, `marker-${String(index)}`);
				const child = start([...shell, script, marker], dir);
				await waitForCommand(child.pid, WINDOWS ? /^ping/i : /^sleep/);
				const report = await stopChildTree(child.pid);
				await Bun.sleep(SETTLE_MS);
				if (existsSync(marker)) return `stop ${String(index)}: the next line ran`;
				return report.complete ? undefined : `stop ${String(index)}: incomplete`;
			}

			const wrong: (string | undefined)[] = [];
			for (let from = 0; from < STOPS; from += AT_ONCE) {
				const batch = Array.from({ length: AT_ONCE }, (_, i) => stopOne(from + i));
				wrong.push(...(await Promise.all(batch)));
			}
			expect(wrong.filter((entry) => entry !== undefined)).toEqual([]);
		},
		{ timeout: 120_000 },
	);

	// In a container without an init nothing collects an orphan. Here the parent never does.
	test.skipIf(process.platform !== 'linux')(
		'a process that has ended but was never collected counts as ended',
		async () => {
			const dir = await testTempDir('aidd-stop-uncollected-');
			const idFile = join(dir, 'child');
			const parent = start(
				['sh', '-c', `sleep 0.2 & echo $! > '${idFile}'; exec sleep 60`],
				dir,
			);
			try {
				await waitForCommand(parent.pid, /^sleep/);
				const pid = Number(readFileSync(idFile, 'utf8'));
				await Bun.sleep(600);
				const held = await openProcess(pid);
				expect(held?.identity.pid).toBe(pid);
				expect(held?.hasExited()).toBe(true);
			} finally {
				await stopChildTree(parent.pid);
			}
		},
	);

	// Git runs a core.fsmonitor program that failed a second time, in the older format (#121895).
	test.skipIf(WINDOWS)(
		'Git does not start its monitor a second time while it is stopped',
		async () => {
			const dir = await testTempDir('aidd-stop-monitor-');
			const log = join(dir, 'starts.log');
			const monitor = join(dir, 'monitor.sh');
			await writeFile(monitor, `#!/bin/sh\necho start >> '${log}'\nsleep 60\n`);
			await chmod(monitor, 0o755);
			expect(await start(['git', 'init', '-q'], dir).exited).toBe(0);
			for (let round = 1; round <= 10; round += 1) {
				const child = start(['git', '-c', `core.fsmonitor=${monitor}`, 'status'], dir);
				await waitForCommand(child.pid, /^sleep/);
				const report = await stopChildTree(child.pid);
				await Bun.sleep(SETTLE_MS);
				expect(report.complete, `round ${String(round)}`).toBe(true);
				expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(round);
			}
		},
		{ timeout: 120_000 },
	);
});
