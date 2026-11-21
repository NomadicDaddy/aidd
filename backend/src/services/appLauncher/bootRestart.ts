import type { BootRestart } from './reconciliation.ts';
import type { AppLaunchRecord } from './shared.ts';

import { webLogger } from '../../logger.ts';
import { encodeProjectId } from '../../paths.ts';
import { MIN_RESTART_GAP_MS } from './watchdog.ts';

/** The slice of AppLauncherService a boot restart uses; narrowed so it can be faked in tests. */
export interface BootRestartLauncher {
	start(projectId: string): Promise<AppLaunchRecord>;
	stop(projectId: string): Promise<AppLaunchRecord>;
}

/**
 * Starts again the apps an aidd restart took down (launched-apps-come-back-after-an-aidd-restart,
 * Phillip #61517). Each app gets one attempt, and attempts are spaced by the watchdog's own gap, so
 * an app that crashes on boot is reported once in the log and its row, not respawned in a loop. A
 * partly alive app has its surviving processes stopped first. A failure is logged and the next app
 * still starts. Runs after boot, so the panel does not wait on it.
 * @param launcher Starts and stops apps by project id.
 * @param restarts The apps boot reconciliation found down, in order.
 * @param wait Pauses between two attempts; injectable so tests need not wait.
 */
export async function restartAfterBoot(
	launcher: BootRestartLauncher,
	restarts: readonly BootRestart[],
	wait: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
): Promise<void> {
	for (const [index, { partial, projectPath }] of restarts.entries()) {
		if (index > 0) await wait(MIN_RESTART_GAP_MS);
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
		}
	}
}
