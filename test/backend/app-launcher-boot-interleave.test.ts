import { describe, expect, test } from 'bun:test';

import {
	type BootRestartLauncher,
	restartAfterBoot,
} from '../../backend/src/services/appLauncher/bootRestart.ts';
import { withProjectLock } from '../../backend/src/services/appLauncher/projectLock.ts';
import type { AppLaunchRecord } from '../../backend/src/services/appLauncher/shared.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { createDb, insertLaunchRow } from './_helpers/app-launcher-db.ts';

// Roger #61784: a manual Start or Stop that lands during a boot restart's attempt, after its
// re-check, must neither interleave with it nor be overwritten by its failure write. The manual
// operations here take the project lock exactly as AppLauncherService.start and stop do.

type Db = ReturnType<typeof createDb>;

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve = (): void => undefined;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function statusOf({ sqlite }: Db, projectPath: string): string | undefined {
	const row = sqlite
		.query<{ status: string }, [string]>(
			'SELECT status FROM app_launches WHERE project_path = ?',
		)
		.get(projectPath);
	return row?.status;
}

function setStatus({ sqlite }: Db, projectPath: string, status: string): void {
	sqlite
		.query('UPDATE app_launches SET status = ? WHERE project_path = ?')
		.run(status, projectPath);
}

async function crashedRow(prefix: string): Promise<{ db: Db; projectPath: string }> {
	const projectPath = await testTempDir(prefix);
	const db = createDb();
	insertLaunchRow(db.sqlite, {
		command: 'bun run dev',
		pid: 1,
		projectDir: projectPath,
		startedAt: 1,
		status: 'crashed',
		stoppedAt: 2,
	});
	return { db, projectPath };
}

describe('boot restart against a concurrent manual operation', () => {
	test('a manual Start during a failing attempt waits, and its running row survives', async () => {
		const { db, projectPath } = await crashedRow('interleave-start-');
		const inStart = deferred();
		const failNow = deferred();
		const order: string[] = [];
		const launcher: BootRestartLauncher = {
			start: async () => {
				order.push('boot start');
				inStart.resolve();
				await failNow.promise;
				throw new Error('crashes on boot');
			},
			stop: async () => {
				throw new Error('not partial');
			},
		};
		const boot = restartAfterBoot(launcher, { db: db.db }, [{ partial: false, projectPath }]);
		await inStart.promise;
		// The operator presses Start while the boot attempt is inside its start.
		const manual = withProjectLock(projectPath, async () => {
			order.push('manual start');
			setStatus(db, projectPath, 'running');
		});
		failNow.resolve();
		await Promise.all([boot, manual]);
		expect(order).toEqual(['boot start', 'manual start']);
		expect(statusOf(db, projectPath)).toBe('running');
		db.sqlite.close();
	});

	test('a manual Start in flight when the turn comes is waited for, then seen by the re-check', async () => {
		const { db, projectPath } = await crashedRow('interleave-stop-');
		const calls: string[] = [];
		const launcher: BootRestartLauncher = {
			start: async (projectId) => {
				calls.push(`start ${projectId}`);
				return { pid: 1, status: 'running' } as AppLaunchRecord;
			},
			stop: async (projectId) => {
				calls.push(`stop ${projectId}`);
				return { pid: null, status: 'stopped' } as AppLaunchRecord;
			},
		};
		const release = deferred();
		const manual = withProjectLock(projectPath, async () => {
			// The operator's Start has begun but not yet persisted its running row.
			await release.promise;
			setStatus(db, projectPath, 'running');
		});
		const boot = restartAfterBoot(launcher, { db: db.db }, [{ partial: false, projectPath }]);
		release.resolve();
		await Promise.all([manual, boot]);
		expect(calls).toEqual([]);
		expect(statusOf(db, projectPath)).toBe('running');
		db.sqlite.close();
	});
});

describe('withProjectLock', () => {
	test('serialises one project, runs others alongside, and releases on a throw', async () => {
		const order: string[] = [];
		const gate = deferred();
		const a1 = withProjectLock('D:/apps/a', async () => {
			order.push('a1 in');
			await gate.promise;
			order.push('a1 out');
			throw new Error('a1 fails');
		});
		const a2 = withProjectLock('D:/apps/a', async () => {
			order.push('a2');
		});
		const b = withProjectLock('D:/apps/b', async () => {
			order.push('b');
		});
		await b;
		expect(order).toEqual(['a1 in', 'b']);
		gate.resolve();
		await expect(a1).rejects.toThrow('a1 fails');
		await a2;
		expect(order).toEqual(['a1 in', 'b', 'a1 out', 'a2']);
	});
});
