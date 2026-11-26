import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { isProcessAlive } from '../../../shared/src/lib/processTree.ts';

import { canonicalProjectPath } from '../../../backend/src/paths.ts';
import { AuditService } from '../../../backend/src/services/auditService.ts';
import { DirectiveLaunchService } from '../../../backend/src/services/directiveLaunchService.ts';
import { ScheduledTaskDispatcher } from '../../../backend/src/services/scheduled/dispatch.ts';
import { scheduledNoProjectPath } from '../../../backend/src/services/scheduled/noProjectDir.ts';
import { SkillLaunchService } from '../../../backend/src/services/skillLaunchService.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { heartbeatTerminator, writeFakeCliEntrypoint } from './heartbeat-stub.ts';
import { removeTempTree } from './remove-temp-tree.ts';
import { createTestServer } from './web-test-server.ts';

// A fake CLI that writes fixed.txt into the directory it was given, then reports itself finished.
const FAKE_CLI = `
const __dir = process.argv[process.argv.indexOf('--project-dir') + 1];
if (__dir) {
	const { writeFile } = await import('node:fs/promises');
	const { join } = await import('node:path');
	await writeFile(join(__dir, 'fixed.txt'), 'fixed');
}
${heartbeatTerminator()}
`;

// A bundled skill, so a scheduled skill target launches through the synthetic skill recipe.
const SKILL = `---
name: fleet-sweep
description: 'Sweep the fleet.'
metadata:
    aidd-category: runtime
---

# Fleet sweep
`;

export type NoProjectHarness = Awaited<ReturnType<typeof noProjectHarness>>;

/**
 * The assembled server's real scheduler, run launcher and pipeline executor, with one fleet root
 * holding one project and aidd's data directory outside it: the narrow-root configuration, where
 * web.allowedRoots leaves aidd's own tree out.
 * @param cliBody What the fake CLI does before it reports itself finished; by default it writes
 *   fixed.txt into the directory it was given.
 * @returns The services, the paths, and a dispose function.
 */
export async function noProjectHarness(cliBody?: string) {
	const temp = await testTempDir('aidd-no-project-launch-');
	const fleet = join(temp, 'fleet');
	const project = join(fleet, 'app');
	await mkdir(join(project, '.aidd'), { recursive: true });
	const dataDir = join(temp, 'aidd-data');
	const rootDir = join(temp, 'aidd-root');
	await mkdir(join(rootDir, 'recipes'), { recursive: true });
	await mkdir(join(rootDir, 'skills', 'fleet-sweep'), { recursive: true });
	await Bun.write(join(rootDir, 'skills', 'fleet-sweep', 'SKILL.md'), SKILL);
	await writeFakeCliEntrypoint(
		rootDir,
		cliBody === undefined ? FAKE_CLI : `${cliBody}\n${heartbeatTerminator()}`,
	);
	const server = await createTestServer(rootDir, temp, { allowedRoots: [fleet], dataDir });
	const { config, database, pipelineService, projectService, runService, telemetryService } =
		server;
	const sqlite = database.sqlite;
	if (sqlite === undefined) throw new Error('The test server has no in-process database');
	const dispatcher = new ScheduledTaskDispatcher(
		new AuditService(
			config,
			projectService,
			runService,
			rootDir,
			telemetryService,
			database.db,
		),
		pipelineService,
		new SkillLaunchService(pipelineService, server.skillService),
		new DirectiveLaunchService(runService, telemetryService),
		() => scheduledNoProjectPath(dataDir),
	);
	const dispose = async (): Promise<void> => {
		runService.markDisposed();
		pipelineService.signalStopAll();
		// A run reads as settled before its own process has exited, and on Windows that process
		// still holds the temp tree, so removing it straight away failed with EBUSY under full-suite
		// load (R22 on b0a2f846, #66170). Wait for every recorded run process first.
		const pids = sqlite
			.query('SELECT pid FROM runs WHERE pid IS NOT NULL')
			.all()
			.map((row) => (row as { pid: number }).pid);
		await database.close();
		await runProcessesExited(pids);
		await removeTempTree(temp);
	};
	const own = canonicalProjectPath(scheduledNoProjectPath(dataDir));
	return {
		dataDir,
		db: database.db,
		dispatcher,
		dispose,
		fleet,
		own,
		temp,
		pipelineService,
		project,
		recipeService: server.recipeService,
		runService,
		sqlite,
	};
}

/**
 * Waits until none of the given run processes is alive, for at most 15 seconds, so a temp tree is
 * removed only once nothing it hosted still holds it. A process still alive after that is left to
 * removeTempTree's own retries.
 * @param pids The recorded run process ids.
 */
async function runProcessesExited(pids: number[]): Promise<void> {
	const until = Date.now() + 15_000;
	while (pids.some((pid) => isProcessAlive(pid)) && Date.now() < until) await Bun.sleep(50);
}

/**
 * Whether a path exists.
 * @param path The path to check.
 * @returns True when it exists.
 */
export async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

/**
 * Polls until a read returns a value that is done, or fails after 12 seconds.
 * @param read Reads the current value.
 * @param done Whether the value has settled.
 * @returns The settled value.
 */
export async function settled<T>(
	read: () => Promise<T | undefined>,
	done: (value: T) => boolean,
): Promise<T> {
	const startedAt = Date.now();
	for (;;) {
		const value = await read();
		if (value !== undefined && done(value)) return value;
		if (Date.now() - startedAt > 12_000) throw new Error('Timed out waiting to settle');
		await Bun.sleep(25);
	}
}
