import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { encodeProjectId } from '../../backend/src/paths.ts';
import {
	type BootRestartLauncher,
	restartAfterBoot,
} from '../../backend/src/services/appLauncher/bootRestart.ts';
import { reconcileOnBoot } from '../../backend/src/services/appLauncher/reconciliation.ts';
import type { AppLaunchRecord } from '../../backend/src/services/appLauncher/shared.ts';
import { MIN_RESTART_GAP_MS } from '../../backend/src/services/appLauncher/watchdog.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { createDb, insertLaunchRow } from './_helpers/app-launcher-db.ts';

// launched-apps-come-back-after-an-aidd-restart (Phillip #61517): an aidd restart that took a
// launched app down starts it again on boot, and a deliberate stop holds.

const SPERNAKIT = 'bun run start';
const GENERIC = 'bun run dev';

/** A pid that has certainly exited: a short child, awaited. */
async function deadPid(): Promise<number> {
	const child = Bun.spawn(['bun', '-e', '0'], { stderr: 'ignore', stdout: 'ignore' });
	await child.exited;
	return child.pid;
}

async function writePidFiles(projectDir: string, pids: Record<string, number>): Promise<void> {
	await mkdir(join(projectDir, 'logs'), { recursive: true });
	for (const [service, pid] of Object.entries(pids))
		await writeFile(join(projectDir, 'logs', `${service}.pid`), String(pid), 'utf8');
}

async function seed(rows: Parameters<typeof insertLaunchRow>[1][]) {
	const { db, sqlite } = createDb();
	for (const row of rows) insertLaunchRow(sqlite, row);
	return { db, sqlite };
}

const statusOf = (sqlite: ReturnType<typeof createDb>['sqlite'], projectDir: string) =>
	(
		sqlite.query('SELECT status FROM app_launches WHERE project_path = ?').get(projectDir) as {
			status: string;
		}
	).status;

describe('boot reconciliation finds what an aidd restart took down', () => {
	test('a generic launch whose tracked process vanished comes back', async () => {
		const projectDir = await testTempDir('boot-generic-');
		const pid = await deadPid();
		const { db, sqlite } = await seed([
			{ command: GENERIC, pid, projectDir, startedAt: 1, status: 'running', stoppedAt: null },
		]);
		expect(await reconcileOnBoot({ db })).toEqual([
			{ partial: false, projectPath: projectDir },
		]);
		expect(statusOf(sqlite, projectDir)).toBe('crashed');
	});

	test('a Spernakit launch that left its pid files behind comes back', async () => {
		const projectDir = await testTempDir('boot-spernakit-crashed-');
		await writePidFiles(projectDir, { backend: await deadPid(), frontend: await deadPid() });
		const { db } = await seed([
			{
				command: SPERNAKIT,
				pid: 1,
				projectDir,
				startedAt: 1,
				status: 'running',
				stoppedAt: null,
			},
		]);
		expect(await reconcileOnBoot({ db })).toEqual([
			{ partial: false, projectPath: projectDir },
		]);
	});

	test('an operator-stopped row and a row already crashed before boot stay down', async () => {
		const stopped = await testTempDir('boot-stopped-');
		const crashed = await testTempDir('boot-was-crashed-');
		const { db, sqlite } = await seed([
			{
				command: GENERIC,
				pid: await deadPid(),
				projectDir: stopped,
				startedAt: 1,
				status: 'stopped',
				stoppedAt: 2,
			},
			{
				command: GENERIC,
				pid: await deadPid(),
				projectDir: crashed,
				startedAt: 1,
				status: 'crashed',
				stoppedAt: 2,
			},
		]);
		expect(await reconcileOnBoot({ db })).toEqual([]);
		expect(statusOf(sqlite, stopped)).toBe('stopped');
		expect(statusOf(sqlite, crashed)).toBe('crashed');
	});

	test('a Spernakit launch whose clean stop removed its pid files stays down', async () => {
		const projectDir = await testTempDir('boot-spernakit-clean-');
		const { db, sqlite } = await seed([
			{
				command: SPERNAKIT,
				pid: 1,
				projectDir,
				startedAt: 1,
				status: 'running',
				stoppedAt: null,
			},
		]);
		expect(await reconcileOnBoot({ db })).toEqual([]);
		expect(statusOf(sqlite, projectDir)).toBe('stopped');
	});

	// aidd's own graceful shutdown never stops a launched app (backend/src/start.ts shutdown does
	// not touch the launcher), so an app it left alive is adopted, not started a second time.
	test('a fully live app is adopted and not started again', async () => {
		const generic = await testTempDir('boot-live-generic-');
		const spernakit = await testTempDir('boot-live-spernakit-');
		await writePidFiles(spernakit, { backend: process.pid });
		const { db, sqlite } = await seed([
			{
				command: GENERIC,
				pid: process.pid,
				projectDir: generic,
				startedAt: 1,
				status: 'running',
				stoppedAt: null,
			},
			{
				command: SPERNAKIT,
				pid: process.pid,
				projectDir: spernakit,
				startedAt: 1,
				status: 'running',
				stoppedAt: null,
			},
		]);
		expect(await reconcileOnBoot({ db })).toEqual([]);
		expect(statusOf(sqlite, generic)).toBe('running');
		expect(statusOf(sqlite, spernakit)).toBe('running');
	});

	test('a Spernakit app only partly alive comes back after its survivors stop', async () => {
		const projectDir = await testTempDir('boot-partial-');
		await writePidFiles(projectDir, { backend: await deadPid(), frontend: process.pid });
		const { db, sqlite } = await seed([
			{
				command: SPERNAKIT,
				pid: process.pid,
				projectDir,
				startedAt: 1,
				status: 'running',
				stoppedAt: null,
			},
		]);
		expect(await reconcileOnBoot({ db })).toEqual([{ partial: true, projectPath: projectDir }]);
		expect(statusOf(sqlite, projectDir)).toBe('running');
	});
});

describe('restartAfterBoot', () => {
	function fakeLauncher(fail: Set<string>) {
		const calls: string[] = [];
		const launcher: BootRestartLauncher = {
			start: async (projectId) => {
				calls.push(`start ${projectId}`);
				if (fail.has(projectId)) throw new Error('crashes on boot');
				return { pid: 42, status: 'running' } as AppLaunchRecord;
			},
			stop: async (projectId) => {
				calls.push(`stop ${projectId}`);
				return { pid: null, status: 'stopped' } as AppLaunchRecord;
			},
		};
		return { calls, launcher };
	}

	test('one attempt each, spaced by the watchdog gap, partial apps stopped first', async () => {
		const [a, b, c] = ['D:/apps/a', 'D:/apps/b', 'D:/apps/c'];
		const { calls, launcher } = fakeLauncher(new Set([encodeProjectId(a)]));
		const waits: number[] = [];
		await restartAfterBoot(
			launcher,
			[
				{ partial: false, projectPath: a },
				{ partial: true, projectPath: b },
				{ partial: false, projectPath: c },
			],
			async (ms) => {
				waits.push(ms);
			},
		);
		// a crashes on boot: it is tried once and reported, and b and c still start.
		expect(calls).toEqual([
			`start ${encodeProjectId(a)}`,
			`stop ${encodeProjectId(b)}`,
			`start ${encodeProjectId(b)}`,
			`start ${encodeProjectId(c)}`,
		]);
		expect(waits).toEqual([MIN_RESTART_GAP_MS, MIN_RESTART_GAP_MS]);
	});

	test('nothing to restart does nothing', async () => {
		const { calls, launcher } = fakeLauncher(new Set());
		await restartAfterBoot(launcher, [], async () => undefined);
		expect(calls).toEqual([]);
	});
});
