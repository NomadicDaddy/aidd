import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import {
	signalAppStop,
	stopTrackedPid,
} from '../../backend/src/services/appLauncher/launchProcess.ts';
import { AppLauncherService } from '../../backend/src/services/appLauncher/launcher.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { FakeMachine } from '../_helpers/fake-machine.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { createDb, insertLaunchRow } from './_helpers/app-launcher-db.ts';
import { webProjectConfig, writeLongRunningProject } from './_helpers/app-launcher-project.ts';

// A stop that didn't happen must not be recorded as one. Nothing real is stopped here: the machine
// is a fake, and the one real number used is this test's own, which the launcher refuses.

const PID = process.ppid; // A live number, for the one check that asks the system.
const at = (ms: number): number => ms * 10_000 + 116_444_736_000_000_000;

describe('stopping a launched app', () => {
	test('stops the app and its server', async () => {
		const machine = new FakeMachine();
		machine.start('app', PID, 1, at(1_000));
		machine.start('server', 200, PID, at(2_000));
		await stopTrackedPid(PID, 5_000, machine.deps);
		expect(machine.stopped).toEqual(['server', 'app']);
	});

	test('fails when the app or its server will not stop', async () => {
		const machine = new FakeMachine();
		machine.start('app', PID, 1, at(1_000));
		machine.start('server', 200, PID, at(2_000), { stoppable: false });
		await expect(stopTrackedPid(PID, 5_000, machine.deps)).rejects.toThrow('pid 200');
	});

	test('fails when the process list cannot be read', async () => {
		const machine = new FakeMachine();
		machine.start('app', PID, 1, at(1_000));
		machine.listFails = true;
		await expect(stopTrackedPid(PID, 5_000, machine.deps)).rejects.toThrow("can't confirm");
	});

	test('fails when the process cannot be told apart', async () => {
		const machine = new FakeMachine();
		machine.start('app', PID, 1, at(1_000), { readable: false });
		await expect(stopTrackedPid(PID, 5_000, machine.deps)).rejects.toThrow("can't tell");
		expect(machine.stopped).toEqual([]);
	});

	test('succeeds, stopping nothing, once the number belongs to a later program', async () => {
		const machine = new FakeMachine();
		machine.start('outside', PID, 1, at(60_000));
		await stopTrackedPid(PID, 5_000, machine.deps);
		expect(machine.stopped).toEqual([]);
	});
});

test("an ended app whose number is now aidd's own settles", async () => {
	const beforeThisTest = performance.timeOrigin - 60_000;
	await stopTrackedPid(process.pid, beforeThisTest);
});

describe('stopping a Spernakit app', () => {
	const ENDED = 2_147_483_646;

	/** Runs a stop script that exits with `code`, after deleting the pid file when asked to. */
	async function stopWith(options: { code: number; deletes?: boolean; pid?: number }) {
		const projectDir = await testTempDir('aidd-app-launcher-pid-files-');
		await mkdir(join(projectDir, 'logs'));
		const { code, deletes = false, pid } = options;
		if (pid !== undefined)
			await writeFile(join(projectDir, 'logs', 'backend.pid'), String(pid), 'utf8');
		const remove = deletes
			? "require('node:fs').rmSync('logs/backend.pid', { force: true });"
			: '';
		await signalAppStop(projectDir, { pid: PID, startedAt: Date.now() }, [
			process.execPath,
			'-e',
			`${remove} process.exit(${String(code)})`,
		]);
	}

	// PID was running before the file was written, as after a copy or a restore. The preload would
	// fail any attempt to stop it.
	test.each([
		['ran', { code: 0, pid: PID }],
		['ran', { code: 0, deletes: true, pid: PID }],
		['failed', { code: 1, pid: PID }],
		['failed', { code: 1, deletes: true, pid: PID }],
	] as const)('names a process still running after the script %s: %o', async (did, options) => {
		await expect(stopWith(options)).rejects.toThrow(
			`stop script ${did}, and its pid files named processes that are still running: ${String(PID)}`,
		);
	});

	test('a failed script with no pid file at all is not a confirmed stop', async () => {
		await expect(stopWith({ code: 1 })).rejects.toThrow("can't confirm");
	});

	test('a script that worked, or found only what a crash left, is one', async () => {
		await stopWith({ code: 0 });
		await stopWith({ code: 1, deletes: true, pid: ENDED });
	});
});

test('a refused stop leaves the row running', async () => {
	const root = canonicalProjectPath(await testTempDir('aidd-app-launcher-refused-'));
	const projectDir = join(root, 'demo-generic-app');
	await writeLongRunningProject(projectDir);
	const { db, sqlite } = createDb();
	const projectService = new ProjectService(webProjectConfig(root));
	const service = new AppLauncherService({ db, exitDrainMs: 300, projectService });
	insertLaunchRow(sqlite, {
		command: 'bun run dev',
		pid: process.pid,
		projectDir,
		startedAt: Date.now(),
		status: 'running',
		stoppedAt: null,
	});
	try {
		await expect(service.stop(encodeProjectId(projectDir))).rejects.toMatchObject({
			status: 500,
		});
		expect(sqlite.query('SELECT status FROM app_launches').get()).toEqual({
			status: 'running',
		});
	} finally {
		sqlite.close();
	}
});
