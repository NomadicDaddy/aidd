import type { WebDatabase } from '../../db/client.ts';
import type { WebRunStatus } from '../../types/run.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';
import type { ProjectService } from '../projectService.ts';

import { getRun } from '../run/queries.ts';
import { IN_FLIGHT_RUN_STATUSES } from '../run/types.ts';
import { AppLauncherService } from './launcher.ts';
import { TargetAppLease } from './targetAppLease.ts';
import { AppWatchdog } from './watchdog.ts';

export interface AppLauncherBundle {
	appLauncherService: AppLauncherService;
	appWatchdog: AppWatchdog;
	targetAppLease: TargetAppLease;
}

/**
 * Builds the app launcher together with the watchdog that supervises what it starts and the lease
 * that starts a down app for the runs and pipeline sessions that verify against it.
 *
 * They are paired here because the watchdog and the lease are useless without the launcher and the
 * launcher leaves crashed apps lying where they fall without the watchdog; boot wires one thing.
 * @param input
 * @param input.db The panel database the launcher records app launches in.
 * @param input.hub Socket hub used to broadcast launch status changes.
 * @param input.projectService Resolves project ids to on-disk project paths.
 * @param input.rootDir The aidd checkout, whose app (the panel itself) is never leased.
 * @returns The launcher, the watchdog that supervises it, and the run lease.
 */
export function createAppLauncher(input: {
	db: WebDatabase;
	hub: WebSocketHub;
	projectService: ProjectService;
	rootDir: string;
}): AppLauncherBundle {
	const appLauncherService = new AppLauncherService(input);
	const targetAppLease = new TargetAppLease({
		isRunFinished: async (runId) => {
			const row = await getRun(input.db, runId);
			return (
				row === undefined || !IN_FLIGHT_RUN_STATUSES.includes(row.status as WebRunStatus)
			);
		},
		launcher: appLauncherService,
		rootDir: input.rootDir,
	});
	return {
		appLauncherService,
		appWatchdog: new AppWatchdog({
			launcher: appLauncherService,
			onRestart: (projectPath, crashed, restarted) =>
				void targetAppLease.adoptRestart(projectPath, crashed, restarted),
		}),
		targetAppLease,
	};
}
