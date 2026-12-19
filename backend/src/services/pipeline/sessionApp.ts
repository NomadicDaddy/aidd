import type { TargetAppLease } from '../appLauncher/targetAppLease.ts';
import type { AppWatchdog } from '../appLauncher/watchdog.ts';

import { webLogger } from '../../logger.ts';

interface SessionAppDeps {
	appWatchdog: AppWatchdog | undefined;
	targetAppLease: TargetAppLease | undefined;
}

/**
 * Bring the project's app up for a pipeline session and keep it up until the session ends.
 *
 * Steps that verify against a dead app park their features rather than fail, so the session would
 * report green with nothing verified. The lease starts the app when it is down (and stops it again
 * at the end if aidd started it), and the watchdog restarts it if it crashes along the way.
 * @param deps The session's app watchdog and lease; either may be absent.
 * @param projectDir The project whose app the session's steps verify against.
 * @param sessionId The pipeline session holding the app.
 * @returns Releases the session's hold, settling once any app aidd started is stopped; call it
 * once, when the session ends.
 */
export async function holdSessionApp(
	deps: SessionAppDeps,
	projectDir: string,
	sessionId: string,
): Promise<() => Promise<void>> {
	await deps.targetAppLease?.holdForSession(projectDir, sessionId).catch((err: unknown) => {
		webLogger.warn({ err, projectDir, sessionId }, 'could not bring the app up for a session');
	});
	await deps.appWatchdog?.watch(projectDir);
	return async () => {
		deps.appWatchdog?.unwatch(projectDir);
		await deps.targetAppLease?.releaseSession(sessionId);
	};
}
