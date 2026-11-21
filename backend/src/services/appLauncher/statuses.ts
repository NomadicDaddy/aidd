import type { WebDatabase } from '../../db/client.ts';
import type { ProjectService } from '../projectService.ts';
import type { AppLaunchRecord } from './shared.ts';

import { appLaunches } from '../../db/schema.ts';
import { getStatus, reconcileRow, toRecord } from './reconciliation.ts';

/**
 * A launch status for every discovered project in one round trip, so the projects list renders
 * launch controls from this single response instead of fanning out to one /status/:id request per
 * project. listProjectNames is the lightweight discovery pass (no per-project metadata compute), so
 * this batch is not gated behind the heavier /projects listing scan. Moved out of launcher.ts.
 * @param deps The web database and project discovery.
 * @param deps.db The web database.
 * @param deps.projectService Project discovery.
 * @returns One record per discovered project, then one per launched row no longer discovered.
 */
export async function allLaunchStatuses(deps: {
	db: WebDatabase;
	projectService: ProjectService;
}): Promise<AppLaunchRecord[]> {
	const reconDeps = { db: deps.db };
	const { projects } = await deps.projectService.listProjectNames();
	const discoveredPaths = new Set(projects.map((project) => project.path));
	const discovered = await Promise.all(
		projects.map((project) => getStatus(reconDeps, project.id, project.path)),
	);
	// Preserve rows for projects launched in the past but no longer discovered, so a
	// still-running app is never silently dropped just because its root moved out of
	// the configured allowed roots.
	const rows = await deps.db.select().from(appLaunches);
	const orphans = await Promise.all(
		rows
			.filter((row) => !discoveredPaths.has(row.projectPath))
			.map(async (row) => toRecord(await reconcileRow(reconDeps, row))),
	);
	return [...discovered, ...orphans];
}

/**
 * Records an app as running with its new pid, inserting its row or replacing a previous one. Moved
 * out of launcher.ts, whose persistRunning logs and broadcasts around it.
 * @param db The web database.
 * @param launch The started app.
 * @param launch.command The launch command's label.
 * @param launch.pid The app's primary pid, when one is known.
 * @param launch.projectPath The project's canonical path.
 * @param launch.startedAt When it started, in epoch milliseconds.
 * @returns The running record.
 */
export async function persistRunningRow(
	db: WebDatabase,
	launch: { command: string; pid: null | number; projectPath: string; startedAt: number },
): Promise<AppLaunchRecord> {
	const { command, pid, projectPath, startedAt } = launch;
	const running = { command, pid, startedAt, status: 'running', stoppedAt: null } as const;
	await db
		.insert(appLaunches)
		.values({ ...running, projectPath, updatedAt: startedAt })
		.onConflictDoUpdate({
			set: { ...running, updatedAt: startedAt },
			target: appLaunches.projectPath,
		});
	return toRecord({ ...running, projectPath });
}
