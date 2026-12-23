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

test('one Spernakit process that will not stop does not spare the other', async () => {
	const projectDir = await testTempDir('aidd-app-launcher-pair-');
	await mkdir(join(projectDir, 'logs'));
	await writeFile(join(projectDir, 'logs', 'backend.pid'), String(process.pid), 'utf8');
	await writeFile(join(projectDir, 'logs', 'frontend.pid'), String(PID), 'utf8');
	const machine = new FakeMachine();
	machine.start('frontend', PID, 1, at(1_000));
	const stopCommand = [process.execPath, '-e', ''] as const;
	const stop = signalAppStop(
		projectDir,
		{ pid: null, startedAt: null },
		stopCommand,
		machine.deps,
	);
	await expect(stop).rejects.toThrow('it is aidd itself');
	expect(machine.stopped).toEqual(['frontend']);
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
