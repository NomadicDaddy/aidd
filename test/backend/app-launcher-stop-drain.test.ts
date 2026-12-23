import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { stopChildTree } from 'aidd-shared/lib/processStop';
import { isProcessAlive } from 'aidd-shared/lib/processTree';
import { type AsyncRemoteCallback, drizzle as drizzleProxy } from 'drizzle-orm/sqlite-proxy';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { WebDatabase } from '../../backend/src/db/client.ts';

import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import * as schema from '../../backend/src/db/schema.ts';
import { executeStatement, type SqlMethod } from '../../backend/src/db/statement.ts';
import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import {
	assertExitSettled,
	LaunchedChildren,
} from '../../backend/src/services/appLauncher/exitTracking.ts';
import { AppLauncherService } from '../../backend/src/services/appLauncher/launcher.ts';
import { HttpError } from '../../backend/src/services/errors.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { allowProcessStops, stopReported } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { insertLaunchRow } from './_helpers/app-launcher-db.ts';
import {
	drainLaunch,
	webProjectConfig,
	writeLongRunningProject,
} from './_helpers/app-launcher-project.ts';

// remediation-20261122-app-launcher-test-closes-database-under-exit-handler, clause 5: a stop waits,
// within its deadline, for the stopped child's exit handling and its status write, so its own write
// is the last; past the deadline it writes nothing and fails with a 504 (Roger #70218, #70226).

/**
 * A web database that can hold the next app_launches UPDATE, and separately the next app_launches
 * SELECT (`readsHeld` counts the held ones), until the test releases each.
 */
function gatedDb() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	// Each UPDATE is numbered as it is issued, so the order shows which one landed last.
	const writes: string[] = [];
	const state = { readsHeld: 0 };
	let issued = 0;
	let gate: Promise<void> | undefined;
	let readGate: Promise<void> | undefined;
	let release = (): void => undefined;
	let releaseRead = (): void => undefined;
	const callback = async (sql: string, params: unknown[], method: SqlMethod) => {
		const update = sql.startsWith('update "app_launches"') ? ++issued : 0;
		if (readGate && sql.startsWith('select') && sql.includes('from "app_launches"')) {
			const held = readGate;
			readGate = undefined;
			state.readsHeld += 1;
			await held;
		}
		if (update && gate) {
			const held = gate;
			gate = undefined;
			writes.push(`held ${String(update)}`);
			await held;
		}
		const result = executeStatement(sqlite, sql, params, method);
		if (update) writes.push(`written ${String(update)}`);
		return result;
	};
	const db = drizzleProxy(callback as AsyncRemoteCallback, { schema }) as unknown as WebDatabase;
	return {
		db,
		holdNextRead: () => {
			readGate = new Promise<void>((resolve) => {
				releaseRead = resolve;
			});
		},
		holdNextUpdate: () => {
			gate = new Promise<void>((resolve) => {
				release = resolve;
			});
		},
		release: () => release(),
		releaseRead: () => releaseRead(),
		sqlite,
		state,
		writes,
	};
}

function rowStatus(sqlite: Database, projectDir: string): string | undefined {
	const row = sqlite
		.query('SELECT status FROM app_launches WHERE project_path = ?')
		.get(projectDir) as null | { status: string };
	return row?.status;
}

async function until(check: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 100 && !check(); attempt += 1) await sleep(50);
	expect(check()).toBe(true);
}

async function launchedProject() {
	const root = canonicalProjectPath(await testTempDir('aidd-app-launcher-drain-'));
	const projectDir = join(root, 'demo-generic-app');
	await writeLongRunningProject(projectDir);
	return { projectDir, projectId: encodeProjectId(projectDir), root };
}

async function waitForMarker(projectDir: string): Promise<void> {
	await until(() => existsSync(join(projectDir, 'dev-marker.txt')));
}

allowProcessStops();

describe('a stop and the stopped child exit handling', () => {
	test('waits for the exit status write and writes after it', async () => {
		const { projectDir, projectId, root } = await launchedProject();
		const gated = gatedDb();
		const projectService = new ProjectService(webProjectConfig(root));
		const service = new AppLauncherService({ db: gated.db, projectService });
		try {
			await service.start(projectId);
			await waitForMarker(projectDir);
			gated.writes.length = 0;
			gated.holdNextUpdate();
			let returned = false;
			const stop = service.stop(projectId).then((record) => {
				returned = true;
				return record;
			});
			await until(() => gated.writes.some((write) => write.startsWith('held')));
			// Longer than the stop's 5 s signal grace, which is all an unwaiting stop would need.
			await Promise.race([stop, sleep(8000)]);
			expect(returned).toBe(false);
			gated.release();
			expect((await stop).status).toBe('stopped');
			// The exit handler's held write lands, and only then the stop's own.
			const held = gated.writes[0] ?? '';
			expect(held.startsWith('held ')).toBe(true);
			const exitWrite = held.replace('held', 'written');
			expect(gated.writes).toHaveLength(3);
			expect(gated.writes[1]).toBe(exitWrite);
			expect(gated.writes[2]).not.toBe(exitWrite);
			expect(rowStatus(gated.sqlite, projectDir)).toBe('stopped');
		} finally {
			gated.release();
			await drainLaunch(service, projectId);
			gated.sqlite.close();
		}
	}, 30_000);

	test('past the deadline writes nothing, fails with a 504, and a later stop drains it', async () => {
		const { projectDir, projectId, root } = await launchedProject();
		const gated = gatedDb();
		const projectService = new ProjectService(webProjectConfig(root));
		const service = new AppLauncherService({ db: gated.db, exitDrainMs: 300, projectService });
		try {
			await service.start(projectId);
			await waitForMarker(projectDir);
			gated.writes.length = 0;
			gated.holdNextUpdate();
			const failed = await service.stop(projectId).catch((err: unknown) => err);
			expect(failed).toBeInstanceOf(HttpError);
			expect((failed as HttpError).status).toBe(504);
			expect((failed as HttpError).message).toContain('exit handling did not finish');
			// Only the exit handler's write was issued, and it is still held: the stop wrote nothing.
			const held = gated.writes[0] ?? '';
			expect(held.startsWith('held ')).toBe(true);
			expect(gated.writes).toEqual([held]);
			expect(rowStatus(gated.sqlite, projectDir)).toBe('running');
			gated.release();
			// The late write is still judged an intentional stop.
			await until(() => rowStatus(gated.sqlite, projectDir) === 'stopped');
			expect((await service.stop(projectId)).status).toBe('stopped');
			expect(gated.writes).toEqual([held, held.replace('held', 'written')]);
		} finally {
			gated.release();
			await drainLaunch(service, projectId);
			gated.sqlite.close();
		}
	}, 30_000);

	test('a running row this process never launched is stopped without waiting', async () => {
		const { projectDir, projectId, root } = await launchedProject();
		const gated = gatedDb();
		const other = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
			stderr: 'ignore',
			stdout: 'ignore',
			windowsHide: true,
		});
		insertLaunchRow(gated.sqlite, {
			command: 'bun run dev',
			pid: other.pid,
			projectDir,
			startedAt: Date.now(),
			status: 'running',
			stoppedAt: null,
		});
		const projectService = new ProjectService(webProjectConfig(root));
		const service = new AppLauncherService({ db: gated.db, exitDrainMs: 300, projectService });
		try {
			expect((await service.stop(projectId)).status).toBe('stopped');
			await until(() => !isProcessAlive(other.pid));
		} finally {
			other.kill();
			await other.exited;
			gated.sqlite.close();
		}
	}, 30_000);
});

describe('the launched-children tracker', () => {
	test('an exit after the deadline times out, then settles and is forgotten', async () => {
		let exit = (): void => undefined;
		const exited = new Promise<number>((resolve) => {
			exit = () => resolve(1);
		});
		const child = { exited, pid: 4242 } as unknown as ReturnType<typeof Bun.spawn>;
		const children = new LaunchedChildren();
		let handled = false;
		children.track('p', child, async () => {
			handled = true;
		});
		expect(children.isRunning('p')).toBe(true);
		expect(await children.drain('p', 4242, 50)).toBe('timeout');
		expect(() => assertExitSettled('timeout', 'p', 'stop', 50)).toThrow(/Stop it again/);
		expect(() => assertExitSettled('timeout', 'p', 'start', 50)).toThrow(/Start it again/);
		expect(await children.drain('p', 999, 50)).toBe('none');
		// A replacement can't take the project while this exit is pending.
		expect(() => children.track('p', child, async () => undefined)).toThrow(/still has/);
		exit();
		expect(await children.drain('p', null, 1000)).toBe('settled');
		expect(handled).toBe(true);
		expect(children.isRunning('p')).toBe(false);
		expect(await children.drain('p', null, 50)).toBe('none');
		expect(() => assertExitSettled('settled', 'p', 'stop', 50)).not.toThrow();
	});
});

// Roger #70297: a start after a child exited on its own, with that exit's UPDATE still pending,
// must not let the old write land on the replacement's row.
describe('a replacement start while the previous exit write is held', () => {
	async function exitedWithWriteHeld(exitDrainMs = 10_000) {
		const project = await launchedProject();
		const gated = gatedDb();
		const projectService = new ProjectService(webProjectConfig(project.root));
		const service = new AppLauncherService({ db: gated.db, exitDrainMs, projectService });
		const first = await service.start(project.projectId);
		await waitForMarker(project.projectDir);
		gated.writes.length = 0;
		gated.holdNextUpdate();
		await stopChildTree(first.pid ?? 0);
		await until(() => gated.writes.some((write) => write.startsWith('held')));
		return { ...project, first, gated, held: gated.writes[0] ?? '', service };
	}

	test('waits for the held write, then starts with its own row', async () => {
		const { first, gated, held, projectDir, projectId, service } = await exitedWithWriteHeld();
		try {
			let started = false;
			const start = service.start(projectId).then((record) => {
				started = true;
				return record;
			});
			await sleep(1000);
			expect(started).toBe(false);
			gated.release();
			const second = await start;
			expect(second.status).toBe('running');
			expect(second.pid).not.toBe(first.pid);
			expect(gated.writes.slice(0, 2)).toEqual([held, held.replace('held', 'written')]);
			expect(rowStatus(gated.sqlite, projectDir)).toBe('running');
		} finally {
			gated.release();
			await drainLaunch(service, projectId);
			gated.sqlite.close();
		}
	}, 30_000);

	test('past the deadline fails with a 504 and starts nothing, and a later start works', async () => {
		const { first, gated, held, projectDir, projectId, service } =
			await exitedWithWriteHeld(300);
		try {
			const failed = await service.start(projectId).catch((err: unknown) => err);
			expect(failed).toBeInstanceOf(HttpError);
			expect((failed as HttpError).status).toBe(504);
			expect((failed as HttpError).message).toContain('Start it again');
			expect(gated.writes).toEqual([held]);
			expect(rowStatus(gated.sqlite, projectDir)).toBe('running');
			gated.release();
			await until(() => rowStatus(gated.sqlite, projectDir) !== 'running');
			const second = await service.start(projectId);
			expect(second.pid).not.toBe(first.pid);
			expect(rowStatus(gated.sqlite, projectDir)).toBe('running');
		} finally {
			gated.release();
			await drainLaunch(service, projectId);
			gated.sqlite.close();
		}
	}, 30_000);

	// #70327: the child is live when the start reads its row, and exits during the start.
	test('a child that exits inside a start lands its held write before the replacement', async () => {
		const { projectDir, projectId, root } = await launchedProject();
		const gated = gatedDb();
		const projectService = new ProjectService(webProjectConfig(root));
		const service = new AppLauncherService({ db: gated.db, projectService });
		try {
			const first = await service.start(projectId);
			await waitForMarker(projectDir);
			gated.writes.length = 0;
			gated.holdNextRead();
			let settled = false;
			const start = service.start(projectId).finally(() => {
				settled = true;
			});
			await until(() => gated.state.readsHeld === 1);
			gated.holdNextUpdate();
			await stopChildTree(first.pid ?? 0);
			await until(() => gated.writes.some((write) => write.startsWith('held')));
			const held = gated.writes[0] ?? '';
			gated.releaseRead();
			await sleep(1000);
			expect(settled).toBe(false);
			gated.release();
			const second = await start;
			expect(second.pid).not.toBe(first.pid);
			expect(gated.writes).toContain(held.replace('held', 'written'));
			expect(rowStatus(gated.sqlite, projectDir)).toBe('running');
		} finally {
			gated.release();
			gated.releaseRead();
			// Whatever the marker last names, so a run on unfenced code leaves no orphan behind.
			const marker = await Bun.file(join(projectDir, 'dev-marker.txt'))
				.text()
				.catch(() => '');
			if (Number(marker) > 0) await stopReported(Number(marker), Date.now());
			// Killing settles no exit write, so the drain must succeed before the close; a failed
			// drain throws first and leaves the database open under its pending write (#70355, #70360).
			await drainLaunch(service, projectId);
			gated.sqlite.close();
		}
	}, 30_000);

	// #70310, #70311: the drain is for an exited child only; a live one gets main's prompt 409.
	test('a repeat start on a live generic app answers 409 at once', async () => {
		const { projectDir, projectId, root } = await launchedProject();
		const gated = gatedDb();
		const projectService = new ProjectService(webProjectConfig(root));
		const service = new AppLauncherService({ db: gated.db, projectService });
		try {
			await service.start(projectId);
			await waitForMarker(projectDir);
			const began = Date.now();
			const repeat = await service.start(projectId).catch((err: unknown) => err);
			expect(repeat).toBeInstanceOf(HttpError);
			expect((repeat as HttpError).status).toBe(409);
			expect(Date.now() - began).toBeLessThan(2000);
		} finally {
			await drainLaunch(service, projectId);
			gated.sqlite.close();
		}
	}, 30_000);
});
