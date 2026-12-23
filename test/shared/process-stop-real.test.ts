import { describe, expect, test } from 'bun:test';

import { ChildProcessReaper } from 'aidd-shared/lib/childProcessReaper';
import { captureDescendants, isProcessAlive } from 'aidd-shared/lib/processTree';

import { holdChild, holdProcess, identifySince } from '../../shared/src/lib/processHold.ts';
import type { ProcessIdentity } from '../../shared/src/lib/processOwnership.ts';
import { stopChildTree, stopOwned } from '../../shared/src/lib/processStop.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

import {
	pollFor,
	readLeakedServerInfo,
	writeLeakFixture,
} from '../_helpers/leaky-server-fixture.ts';
import { allowStopsOfNamed } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The first tests to stop real processes: only the ones named here, whatever the code decides.
const mine = allowStopsOfNamed();

async function childOfThisTest(pid: number): Promise<ProcessIdentity> {
	const held = await holdChild(pid);
	held?.release();
	if (held === null)
		throw new Error(`the started process ${String(pid)} could not be identified`);
	return held.identity;
}

/** The shell that started the server: a child of the intermediate, or the intermediate itself. */
async function shellOf(server: ProcessIdentity, intermediate: number): Promise<ProcessIdentity> {
	const shell = await identifySince(server.ppid ?? 0, Date.now());
	if (shell === null || (shell.pid !== intermediate && shell.ppid !== intermediate))
		throw new Error("the server's shell is not one this test started");
	return shell;
}

async function gone(pid: number): Promise<string | undefined> {
	return await pollFor(() => Promise.resolve(isProcessAlive(pid) ? undefined : 'gone'), 5_000);
}

interface Pair {
	child: ProcessIdentity;
	parent: ReturnType<typeof Bun.spawn>;
}

/** A parent of ours that starts a detached child, reports its number, and waits. */
async function startPair(): Promise<Pair> {
	const script =
		'const { spawn } = require("node:child_process"); ' +
		'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], ' +
		'{ detached: true, stdio: "ignore", windowsHide: true }); ' +
		'child.unref(); console.log(child.pid); setTimeout(() => {}, 60000);';
	const parent = Bun.spawn([process.execPath, '-e', script], {
		stderr: 'ignore',
		stdin: 'ignore',
		stdout: 'pipe',
		windowsHide: true,
	});
	const reader = parent.stdout.getReader();
	const { value } = await reader.read();
	reader.releaseLock();
	const pid = Number(new TextDecoder().decode(value).trim());
	const child = await identifySince(pid, Date.now());
	if (child === null) throw new Error(`the started child ${String(pid)} could not be identified`);
	await mine(child, await childOfThisTest(parent.pid));
	return { child, parent };
}

async function endPair({ child, parent }: Pair): Promise<void> {
	parent.kill();
	await stopOwned([child]);
}

describe('stopping real processes this test started', () => {
	test('a parent and its detached child both end, and nothing else is reported', async () => {
		const pair = await startPair();
		try {
			const report = await stopChildTree(pair.parent.pid);
			expect(report.complete).toBe(true);
			// The parent may end by itself once its console is stopped.
			expect(report.stopped.map(({ pid }) => pid)).toContain(pair.child.pid);
			expect(await gone(pair.child.pid)).toBe('gone');
			expect(await gone(pair.parent.pid)).toBe('gone');
		} finally {
			await endPair(pair);
		}
	});

	test('descendants captured before the parent ended can still be stopped after it', async () => {
		const pair = await startPair();
		try {
			const captured = await captureDescendants(await childOfThisTest(pair.parent.pid));
			const programs = captured.filter(({ name }) => name?.toLowerCase() !== 'conhost.exe');
			expect(programs.map(({ pid }) => pid)).toEqual([pair.child.pid]);
			pair.parent.kill();
			await pair.parent.exited;
			expect(isProcessAlive(pair.child.pid)).toBe(true);
			expect((await stopOwned(programs)).stopped).toHaveLength(1);
			expect(await gone(pair.child.pid)).toBe('gone');
		} finally {
			await endPair(pair);
		}
	});

	test('the same number under another start time is left alone', async () => {
		const pair = await startPair();
		try {
			const other = { ...pair.child, startId: `${pair.child.startId}0` };
			expect(await holdProcess(other)).toBeNull();
			expect((await stopOwned([other])).stopped).toEqual([]);
			expect(isProcessAlive(pair.child.pid)).toBe(true);
		} finally {
			await endPair(pair);
		}
	});
});

describe('ChildProcessReaper (real processes)', () => {
	test(
		'a leaked listening grandchild that outlives the backend is reaped at teardown',
		async () => {
			const dir = await testTempDir('aidd-reaper-');
			const { grandchildPath, infoPath, intermediatePath } = await writeLeakFixture(dir);
			const reaper = new ChildProcessReaper({ activityDelayMs: 50, intervalMs: 200 });
			let leaked: ProcessIdentity | undefined;
			try {
				const intermediate = Bun.spawn(
					[process.execPath, 'run', intermediatePath, grandchildPath, infoPath],
					{ stderr: 'inherit', stdin: 'ignore', stdout: 'ignore', windowsHide: true },
				);
				await mine(await childOfThisTest(intermediate.pid));
				reaper.attach(intermediate.pid);
				const info = await pollFor(() => readLeakedServerInfo(infoPath), 20_000);
				leaked = (await identifySince(info.pid, Date.now())) ?? undefined;
				if (leaked === undefined) throw new Error('the server could not be identified');
				await mine(leaked, await shellOf(leaked, intermediate.pid));
				// The server must actually be listening before we tear anything down.
				const response = await fetch(`http://127.0.0.1:${info.port}/`);
				expect(await response.text()).toBe('ok');
				// The tracker must link the grandchild while the intermediate chain is alive.
				await pollFor(
					() =>
						Promise.resolve(reaper.trackedPids().includes(info.pid) ? true : undefined),
					15_000,
				);
				await intermediate.exited;
				// The backend (intermediate) is gone; the listener survived it — the leak.
				expect(isProcessAlive(info.pid)).toBe(true);
				const reaped = await reaper.reap();
				expect(reaped).toContain(info.pid);
				await pollFor(
					() => Promise.resolve(isProcessAlive(info.pid) ? undefined : true),
					5_000,
				);
				expect(isProcessAlive(info.pid)).toBe(false);
			} finally {
				reaper.stop();
				if (leaked !== undefined) await stopOwned([leaked]);
				await removeTempTree(dir);
			}
		},
		{ timeout: 60_000 },
	);
});
