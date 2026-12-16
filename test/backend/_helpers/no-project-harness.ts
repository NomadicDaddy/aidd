import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { isProcessAlive } from '../../../shared/src/lib/processTree.ts';

import { canonicalProjectPath } from '../../../backend/src/paths.ts';
import { AuditService } from '../../../backend/src/services/auditService.ts';
import { DirectiveLaunchService } from '../../../backend/src/services/directiveLaunchService.ts';
import { ScheduledTaskDispatcher } from '../../../backend/src/services/scheduled/dispatch.ts';
import { scheduledNoProjectPath } from '../../../backend/src/services/scheduled/noProjectDir.ts';
import { SkillLaunchService } from '../../../backend/src/services/skillLaunchService.ts';
import { removeTempTreeOrLeave } from '../../../scripts/lib/test-temp-root.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { heartbeatTerminator, writeFakeCliEntrypoint } from './heartbeat-stub.ts';
import { createTestServer } from './web-test-server.ts';

/** Why a tree left at the end of dispose holds nothing the test owns, for the log line. */
const LEFT_CONTEXT =
	'[no-project harness] (the database is closed and every recorded run process has exited)';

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
 * @param afterFinished What it does after reporting itself finished, while its run already reads
 *   as settled (used to hold the process alive across the start of dispose).
 * @returns The services, the paths, and a dispose function.
 */
export async function noProjectHarness(cliBody?: string, afterFinished = '') {
	const temp = await testTempDir('aidd-no-project-launch-');
	const fleet = join(temp, 'fleet');
	const project = join(fleet, 'app');
	await mkdir(join(project, '.aidd'), { recursive: true });
	const dataDir = join(temp, 'aidd-data');
	const rootDir = join(temp, 'aidd-root');
	await mkdir(join(rootDir, 'recipes'), { recursive: true });
	await mkdir(join(rootDir, 'skills', 'fleet-sweep'), { recursive: true });
	await Bun.write(join(rootDir, 'skills', 'fleet-sweep', 'SKILL.md'), SKILL);
	// The run processes' own pids, written by the fake CLI itself, in a folder of their own so they
	// never show in a test's checkout. On Windows a detached run's row keeps pid null (the spawned
	// pwsh bridge isn't the run), and a terminal-only heartbeat never records the CLI's pid, so the
	// runs table alone misses the very process that holds the tree (Roger #66187).
	const pidsDir = await testTempDir('aidd-no-project-pids-');
	const pidsFile = join(pidsDir, 'run-pids.txt');
	await writeFakeCliEntrypoint(
		rootDir,
		`${pidRecorder(pidsFile)}${cliBody === undefined ? FAKE_CLI : `${cliBody}\n${heartbeatTerminator()}`}\n${afterFinished}`,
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
	// A test may dispose early to check what dispose waits for, and the cleanup list calls it again:
	// every call after the first returns that same in-flight disposal, so cleanup awaits it rather
	// than racing on while it is still pending (Roger #66214).
	let disposal: Promise<void> | undefined;
	const dispose = (): Promise<void> => (disposal ??= disposeOnce());
	const disposeOnce = async (): Promise<void> => {
		runService.markDisposed();
		pipelineService.signalStopAll();
		// A run reads as settled before its own process has exited, and on Windows that process
		// still holds the temp tree, so removing it straight away failed with EBUSY under full-suite
		// load (R22 on b0a2f846, #66170). Wait for every run process first: those the fake CLI
		// recorded (itself and, on Windows, its relauncher) and any the runs table holds.
		const pids = [
			...(await recordedPids(pidsFile)),
			...sqlite
				.query('SELECT pid FROM runs WHERE pid IS NOT NULL')
				.all()
				.map((row) => (row as { pid: number }).pid),
		];
		// A failed close throws here and fails the test: the database is the harness's own.
		await database.close();
		const alive = await runProcessesExited(pids);
		// A run process the harness started that outlives the wait is a real failure, and the tree is
		// left for it rather than removed under it (Roger #69695).
		if (alive.length > 0)
			throw new Error(
				`no-project harness: run process(es) ${alive.join(', ')} still alive 15 s into dispose; ${temp} is left for them`,
			);
		// With both clean, a tree still busy after the retries holds nothing the test owns, so it is
		// left and logged instead of failing the test (#69398, #69488; Steward #69697).
		await removeTempTreeOrLeave(temp, LEFT_CONTEXT);
		await removeTempTreeOrLeave(pidsDir, LEFT_CONTEXT);
	};
	const own = canonicalProjectPath(scheduledNoProjectPath(dataDir));
	return {
		/** The server's live config; a test may set applicationsRoot on it before it dispatches. */
		config,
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
		/** The run process ids the fake CLI has recorded so far. */
		runPids: () => recordedPids(pidsFile),
		runService,
		sqlite,
	};
}

/**
 * Source that makes the fake CLI append its own pid and its parent's to `file`. On Windows the
 * parent is the detached relauncher, which runs from the harness's temp tree and exits only after
 * the CLI does.
 * @param file Where the pids go.
 * @returns A line of TypeScript to put before the CLI's own body.
 */
function pidRecorder(file: string): string {
	return `await (await import('node:fs/promises')).appendFile(${JSON.stringify(file)}, process.pid + '\\n' + process.ppid + '\\n');\n`;
}

/**
 * The pids the fake CLI recorded, or none when it never ran.
 * @param file The pid file.
 * @returns The recorded pids.
 */
async function recordedPids(file: string): Promise<number[]> {
	const text = await readFile(file, 'utf8').catch(() => '');
	// Where the server spawns the CLI directly rather than through the Windows relauncher, its
	// parent is this test process, which never exits while the test runs, so it is left out.
	return text
		.split('\n')
		.map(Number)
		.filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

/**
 * Waits until none of the given run processes is alive, for at most `waitMs`, so a temp tree is
 * removed only once nothing it hosted still holds it.
 * @param pids The recorded run process ids.
 * @param waitMs How long to wait; 15 seconds by default.
 * @returns The pids still alive when the wait ended, empty when every one exited.
 */
export async function runProcessesExited(pids: number[], waitMs = 15_000): Promise<number[]> {
	const until = Date.now() + waitMs;
	while (pids.some((pid) => isProcessAlive(pid)) && Date.now() < until) await Bun.sleep(50);
	return pids.filter((pid) => isProcessAlive(pid));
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
