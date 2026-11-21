import { and, eq, ne } from 'drizzle-orm';

import type { BootRestart, ReconciliationDeps } from './reconciliation.ts';
import type { AppLaunchRecord } from './shared.ts';

import { appLaunches } from '../../db/schema.ts';
import { webLogger } from '../../logger.ts';
import { encodeProjectId } from '../../paths.ts';
import { withProjectLock } from './projectLock.ts';
import { isPartlyAlive, readRow } from './reconciliation.ts';
import { MIN_RESTART_GAP_MS } from './watchdog.ts';

/**
 * The slice of AppLauncherService a boot restart uses, narrowed so it can be faked in tests. These
 * are the held operations: they take no lock, because the caller already holds the project.
 */
export interface BootRestartLauncher {
	start(projectId: string): Promise<AppLaunchRecord>;
	stop(projectId: string): Promise<AppLaunchRecord>;
}

/**
 * Whether the app is still in the state boot reconciliation found it in, read again when its turn
 * comes: up to 30 s can pass, and an operator Stop or Start in that time wins (Roger #61757). A
 * crashed app must still be crashed; a partly alive one must still say running and still be only
 * partly alive, so a healthy instance started since is never stopped.
 * @param deps The web database.
 * @param restart The app as boot reconciliation found it.
 * @returns True when the app is still down in the way it was found.
 */
async function stillDown(deps: ReconciliationDeps, restart: BootRestart): Promise<boolean> {
	const row = await readRow(deps, restart.projectPath);
	if (row === undefined) return false;
	if (!restart.partial) return row.status === 'crashed';
	return row.status === 'running' && (await isPartlyAlive(row));
}

/**
 * A failed boot restart leaves the row crashed, never stopped: it was not a deliberate stop. Called
 * under the project lock, so no manual operation can have written the row since the attempt began;
 * the running guard keeps even a running row the attempt did not write from being overwritten.
 * @param deps The web database.
 * @param projectPath The app whose row is settled.
 */
async function markCrashed(deps: ReconciliationDeps, projectPath: string): Promise<void> {
	const now = Date.now();
	await deps.db
		.update(appLaunches)
		.set({ status: 'crashed', stoppedAt: now, updatedAt: now })
		.where(and(eq(appLaunches.projectPath, projectPath), ne(appLaunches.status, 'running')));
}

/**
 * Starts again the apps an aidd restart took down (launched-apps-come-back-after-an-aidd-restart,
 * Phillip #61517). Each app gets one attempt, and attempts are spaced by the watchdog's own gap, so
 * an app that crashes on boot is reported once, in the log and as a crashed row, not respawned in
 * a loop. A partly alive app has its surviving processes stopped first. An app whose state changed
 * before its turn is left as it is. Runs after boot, so the panel does not wait on it.
 * @param launcher Starts and stops apps by project id.
 * @param deps The web database, to read and settle each app's row.
 * @param restarts The apps boot reconciliation found down, in order.
 * @param wait Pauses between two attempts; injectable so tests need not wait.
 */
export async function restartAfterBoot(
	launcher: BootRestartLauncher,
	deps: ReconciliationDeps,
	restarts: readonly BootRestart[],
	wait: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
): Promise<void> {
	for (const [index, restart] of restarts.entries()) {
		if (index > 0) await wait(MIN_RESTART_GAP_MS);
		// Nothing escapes an item: this runs detached from boot, so a throw here would be an
		// unhandled rejection, and one app's failure must not stop the next app's turn.
		try {
			await restartOne(launcher, deps, restart);
		} catch (err) {
			webLogger.warn(
				{ err, projectPath: restart.projectPath },
				'app launcher boot restart failed',
			);
		}
	}
}

async function restartOne(
	launcher: BootRestartLauncher,
	deps: ReconciliationDeps,
	restart: BootRestart,
): Promise<void> {
	// One hold covers the re-check, the stop and the start, so a manual Start or Stop of this app
	// either finished before the re-check, which sees it, or waits until the attempt is settled.
	await withProjectLock(restart.projectPath, () => attempt(launcher, deps, restart));
}

async function attempt(
	launcher: BootRestartLauncher,
	deps: ReconciliationDeps,
	restart: BootRestart,
): Promise<void> {
	const { partial, projectPath } = restart;
	if (!(await stillDown(deps, restart))) {
		webLogger.info(
			{ partial, projectPath },
			'app launcher boot restart skipped: state changed',
		);
		return;
	}
	const projectId = encodeProjectId(projectPath);
	try {
		if (partial) await launcher.stop(projectId);
		const record = await launcher.start(projectId);
		webLogger.info(
			{ partial, pid: record.pid, projectPath, status: record.status },
			'app launcher restarted an app aidd lost on restart',
		);
	} catch (err) {
		webLogger.warn(
			{ err, partial, projectPath },
			'app launcher could not restart an app aidd lost on restart',
		);
		await markCrashed(deps, projectPath);
	}
}
