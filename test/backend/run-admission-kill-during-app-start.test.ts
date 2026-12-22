import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import type { AppLaunchRecord } from '../../backend/src/services/appLauncher/shared.ts';

import { runs } from '../../backend/src/db/schema.ts';
import { TargetAppLease } from '../../backend/src/services/appLauncher/targetAppLease.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { makeLauncherRoot, makeProject, makeService } from './_helpers/admission-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { allowLoadedMachine } from './_helpers/wait-for-state.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// remediation-20261113-unlaunched-target-app-parks-ui-verification (Roger #107461): bringing a
// run's app up can take a minute, and the run can be killed meanwhile. The spawn re-checks the
// row first, so a killed run is never started, keeps its killed row, and gives its app hold back.

allowLoadedMachine();

async function until(check: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await Bun.sleep(25);
	expect(check()).toBe(true);
}

/** A project app that is down until the test lets its start finish. */
function gatedApp(projectPath: string) {
	const app = { running: false, startCalled: false, stops: 0 };
	let finishStart = (): void => undefined;
	const startGate = new Promise<void>((resolve) => {
		finishStart = resolve;
	});
	const record = (): AppLaunchRecord => ({
		command: 'bun run dev',
		pid: app.running ? 4242 : null,
		projectId: 'sample-project',
		projectPath,
		startedAt: app.running ? 1 : null,
		status: app.running ? 'running' : 'stopped',
		stoppedAt: null,
	});
	const launcher = {
		getStatus: async (): Promise<AppLaunchRecord> => record(),
		start: async (): Promise<AppLaunchRecord> => {
			app.startCalled = true;
			await startGate;
			app.running = true;
			return record();
		},
		stop: async (_projectId: string, expected: { pid: null | number }) => {
			if (app.running && expected.pid === 4242) {
				app.stops += 1;
				app.running = false;
			}
			return record();
		},
	};
	return { app, finishStart, launcher };
}

describe('a run killed while its app is brought up', () => {
	test('is never spawned, keeps its killed row, and gives its app hold back', async () => {
		const workspace = await testTempDir('aidd-admit-kill-app-');
		const marker = join(workspace, 'spawned.txt');
		const rootDir = await makeLauncherRoot(
			`await Bun.write(${JSON.stringify(marker)}, 'spawned');\n`,
		);
		try {
			const projectDir = await makeProject(workspace);
			await Bun.write(
				join(projectDir, 'config.json'),
				JSON.stringify({ frontendPort: 39871 }),
			);
			const { db, service, sqlite } = makeService({
				allowedRoot: workspace,
				dataDir: join(workspace, 'data'),
				rootDir,
			});
			const { app, finishStart, launcher } = gatedApp(projectDir);
			const lease = new TargetAppLease({
				isRunFinished: async () => false,
				launcher,
				probe: async () => (app.running ? 'live' : 'unreachable'),
				readyPollMs: 1,
				readyTimeoutMs: 50,
				rootDir,
			});
			service.setTargetAppLease(lease);
			try {
				const launching = service.launchRun(
					{ projectDir },
					{ initiator: 'operator', launcher: TEST_LAUNCHER },
				);
				await until(() => app.startCalled);
				const [row] = await db.select().from(runs);
				if (!row) throw new Error('the launched run has no row');
				await service.killRun(row.id);
				finishStart();
				await launching;
				await until(() => app.stops === 1);
				expect((await service.getRun(row.id))?.status).toBe('killed');
				// Long enough for a spawned fake CLI to have written its marker.
				await Bun.sleep(1500);
				expect(await Bun.file(marker).exists()).toBe(false);
			} finally {
				finishStart();
				lease.dispose();
				service.markDisposed();
				sqlite.close();
			}
		} finally {
			await removeTempTree(workspace);
			await removeTempTree(rootDir);
		}
	}, 60_000);
});
