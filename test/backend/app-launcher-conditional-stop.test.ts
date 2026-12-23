import { describe, expect, test } from 'bun:test';
import { isProcessAlive } from 'aidd-shared/lib/processTree';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import { AppLauncherService } from '../../backend/src/services/appLauncher/launcher.ts';
import { withProjectLock } from '../../backend/src/services/appLauncher/projectLock.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { createDb, insertLaunchRow } from './_helpers/app-launcher-db.ts';
import { webProjectConfig, writeLongRunningProject } from './_helpers/app-launcher-project.ts';

// remediation-20261113-unlaunched-target-app-parks-ui-verification (Roger #107417): the target-app
// lease stops only the instance aidd started, and the launcher checks that under the same project
// lock as the stop, so an operator replacement made while the stop waits is never killed.

function idleProcess(): ReturnType<typeof Bun.spawn> {
	return Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
}

async function until(check: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 100 && !check(); attempt += 1) await sleep(50);
	expect(check()).toBe(true);
}

async function setup() {
	const root = canonicalProjectPath(await testTempDir('aidd-app-launcher-conditional-'));
	const projectDir = join(root, 'demo-generic-app');
	await writeLongRunningProject(projectDir);
	const { db, sqlite } = createDb();
	const projectService = new ProjectService(webProjectConfig(root));
	const service = new AppLauncherService({ db, exitDrainMs: 300, projectService });
	return { projectDir, projectId: encodeProjectId(projectDir), service, sqlite };
}

allowProcessStops();

describe('a stop keyed to one launch instance', () => {
	test('leaves a replacement the operator made before the stop took the lock', async () => {
		const { projectDir, projectId, service, sqlite } = await setup();
		const ours = idleProcess();
		const theirs = idleProcess();
		// Recorded once both run, as a launch row is: a stop needs that to know them again.
		const startedAt = Date.now();
		insertLaunchRow(sqlite, {
			command: 'bun run dev',
			pid: ours.pid,
			projectDir,
			startedAt,
			status: 'running',
			stoppedAt: null,
		});
		try {
			let stop: Promise<Awaited<ReturnType<typeof service.stop>>> | undefined;
			await withProjectLock(projectDir, async () => {
				stop = service.stop(projectId, { pid: ours.pid, startedAt });
				// The operator's restart lands while the keyed stop waits for the lock.
				sqlite
					.query('UPDATE app_launches SET pid = ?, started_at = ? WHERE project_path = ?')
					.run(theirs.pid, startedAt + 1, projectDir);
				await sleep(50);
			});
			const record = await stop;
			expect(record?.status).toBe('running');
			expect(record?.pid).toBe(theirs.pid);
			expect(isProcessAlive(theirs.pid)).toBe(true);

			// Control: keyed to the instance that is running, the same stop does stop it.
			const stopped = await service.stop(projectId, {
				pid: theirs.pid,
				startedAt: startedAt + 1,
			});
			expect(stopped.status).toBe('stopped');
			await until(() => !isProcessAlive(theirs.pid));
		} finally {
			ours.kill();
			theirs.kill();
			await ours.exited;
			await theirs.exited;
			sqlite.close();
		}
	}, 30_000);
});
