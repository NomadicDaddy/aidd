import type { ResolvedConfig, ResolvedWebConfig } from 'aidd-shared/config';
import { Database } from 'bun:sqlite';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wrapWebDatabase } from '../../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../../backend/src/db/migrate.ts';
import { ProjectService } from '../../../backend/src/services/projectService.ts';
import { RunService } from '../../../backend/src/services/runService.ts';
import { TelemetryService } from '../../../backend/src/services/telemetryService.ts';
import { WebSocketHub } from '../../../backend/src/webSocketHub.ts';
import { isProcessAlive } from '../../../shared/src/lib/processTree.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { writeFakeCliEntrypoint } from './heartbeat-stub.ts';
import { waitForState } from './wait-for-state.ts';

// Shared RunService harness for the admission-queue suites: an in-memory migrated database, a fake
// CLI entrypoint, and a witness directory naming the runs that actually started a child.

/**
 * A fake run that records its pid under its run id, then stays up until `releaseHeldRuns` frees
 * it. A child on a timer instead would race the test: on a loaded machine it can exit before the
 * test has looked. It also ends when the test process or the workspace is gone, so a crashed test
 * leaves nothing running.
 * @param witnessDir Where each child records itself; its parent folder must already exist.
 * @returns The script for `makeLauncherRoot`.
 */
export function heldRun(witnessDir: string): string {
	const dir = JSON.stringify(witnessDir);
	const release = JSON.stringify(releaseFile(witnessDir));
	return `
{
	const { existsSync } = await import('node:fs');
	const { mkdir, rename, writeFile } = await import('node:fs/promises');
	const { join } = await import('node:path');
	const __witness = join(${dir}, process.env.AIDD_EXT_RUN_ID || 'unknown');
	await mkdir(${dir}, { recursive: true });
	await writeFile(__witness + '.tmp', String(process.pid));
	await rename(__witness + '.tmp', __witness + '.pid');
	const __testAlive = () => {
		try {
			process.kill(${process.pid}, 0);
			return true;
		} catch (error) {
			return error?.code === 'EPERM';
		}
	};
	const __held = () => existsSync(${dir}) && !existsSync(${release}) && __testAlive();
	while (__held()) await Bun.sleep(25);
}
`;
}

function releaseFile(witnessDir: string): string {
	return `${witnessDir}.release`;
}

/**
 * The runs that started a child.
 * @param witnessDir The directory given to `heldRun`.
 * @returns Their ids, sorted.
 */
export async function spawnedRunIds(witnessDir: string): Promise<string[]> {
	const names = await readdir(witnessDir).catch((): string[] => []);
	return names
		.filter((name) => name.endsWith('.pid'))
		.map((name) => name.slice(0, -'.pid'.length))
		.sort();
}

export async function waitForSpawnedRuns(witnessDir: string, expected: number): Promise<string[]> {
	return waitForState({
		awaiting: `${expected} spawned children`,
		describe: (ids) => `${ids.length} (${ids.join(', ') || 'none'})`,
		done: (ids) => ids.length >= expected,
		read: () => spawnedRunIds(witnessDir),
	});
}

/**
 * Frees every held run and waits for those that started to exit, so the temp tree is removed only
 * once nothing holds it. Call it from a `finally`: a failed assertion must not leave one running.
 * @param witnessDir The directory given to `heldRun`.
 */
export async function releaseHeldRuns(witnessDir: string): Promise<void> {
	await Bun.write(releaseFile(witnessDir), '');
	const pids = await Promise.all(
		(await spawnedRunIds(witnessDir)).map(async (id) =>
			Number(await readFile(join(witnessDir, `${id}.pid`), 'utf8')),
		),
	);
	await waitForState({
		awaiting: 'released runs to exit',
		describe: (alive) => `still running: ${alive.join(', ')}`,
		done: (alive) => alive.length === 0,
		read: () => pids.filter((pid) => isProcessAlive(pid)),
	});
}

export async function makeProject(root: string): Promise<string> {
	const projectDir = join(root, 'sample-project');
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	await Bun.write(join(projectDir, '.aidd', 'spec.md'), '# Sample\n');
	return projectDir;
}

export async function makeLauncherRoot(script: string): Promise<string> {
	const root = await testTempDir('aidd-admit-root-');
	await writeFakeCliEntrypoint(root, script);
	await Bun.write(join(root, 'VERSION'), 'test-version\n');
	return root;
}

function makeConfig(web: ResolvedWebConfig): { web: ResolvedWebConfig } & ResolvedConfig {
	return {
		cli: 'native',
		dirtyTreeThreshold: 50,
		idleNudgeTimeoutSeconds: 600,
		idleTimeoutSeconds: 900,
		maxConsecutiveTimeoutRetries: 2,
		maxIterations: null,
		noClean: false,
		noWorkBackoffMs: 30_000,
		quitOnAbort: 0,
		rateLimitBackoffSeconds: 300,
		rateLimitBufferSeconds: 60,
		reasoningEffort: 'low',
		timeoutSeconds: 3600,
		preflightDoctor: false,
		web,
	};
}

export function makeService(input: {
	allowedRoot: string;
	dataDir: string;
	rootDir: string;
	web?: Partial<ResolvedWebConfig>;
}): { db: ReturnType<typeof wrapWebDatabase>['db']; service: RunService; sqlite: Database } {
	const sqlite = new Database(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON;');
	migrateWebDatabase(sqlite);
	const web = {
		allowRemote: false,
		allowedOrigins: [],
		allowedRoots: [input.allowedRoot],
		dataDir: input.dataDir,
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules'],
		maxConcurrentRuns: 2,
		maxConcurrentRunsPerProject: 2,
		autoChainLimit: 3,
		autoChainRuns: false,
		useWorktrees: false,
		port: 3210,
		spernakitFleetManifest: null,
		spernakitInitScript: null,
		spernakitTemplateRef: null,
		showSpernakitProject: false,
		spernakitTemplateRepo: 'NomadicDaddy/spernakit',
		templates: [],
		traceDataMovement: true,
		...input.web,
	};
	const { db, commands } = wrapWebDatabase(sqlite);
	return {
		db,
		service: new RunService(
			makeConfig(web),
			db,
			commands,
			new WebSocketHub(),
			new ProjectService(web),
			input.rootDir,
			new TelemetryService({ commands, db }),
		),
		sqlite,
	};
}
