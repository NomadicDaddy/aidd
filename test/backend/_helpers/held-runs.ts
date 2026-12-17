import { EXT_RUN_ID_ENV } from 'aidd-shared/metadata/active-runs';
import { mkdirSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isProcessAlive } from '../../../shared/src/lib/processTree.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { makeLauncherRoot } from './admission-harness.ts';
import { removeTempTree } from './remove-temp-tree.ts';
import { waitForState } from './wait-for-state.ts';

interface Launch {
	child: ReturnType<typeof Bun.spawn>;
	runId: string;
}

interface Witness {
	pid: number;
	runId: string;
}

export interface HeldRuns {
	/**
	 * Frees every held run and waits until each launch has ended. `withHeldRuns` does this before
	 * it removes the temp trees, so nothing can still be using them.
	 */
	release: (backstopMs?: number) => Promise<void>;
	/** The fake run: the fake CLI entrypoint's script. */
	script: string;
	/** The runs that started a child, sorted. A run that started two is listed twice. */
	spawnedIds: () => Promise<string[]>;
	waitForSpawned: (expected: number) => Promise<string[]>;
}

/**
 * Runs `body` with a fake CLI whose runs are held, then releases them, waits for every launch to
 * end and removes both temp trees. `Bun.spawn` is replaced only inside this call, and is put back
 * however setup, `body` or teardown ends.
 * @param input What to set up.
 * @param input.prefix Names the workspace's temp folder.
 * @param input.script Builds the fake CLI's script from the held run's; by default, that alone.
 * @param body The test, given the held runs, the fake CLI's root and the workspace.
 */
export async function withHeldRuns(
	input: { prefix: string; script?: (held: string, workspace: string) => string },
	body: (context: { held: HeldRuns; rootDir: string; workspace: string }) => Promise<void>,
): Promise<void> {
	const workspace = await testTempDir(input.prefix);
	const { held, restoreSpawn } = holdRuns(join(workspace, 'spawn-witness'));
	let rootDir: string | undefined;
	try {
		rootDir = await makeLauncherRoot(input.script?.(held.script, workspace) ?? held.script);
		await body({ held, rootDir, workspace });
	} finally {
		try {
			await held.release();
			await removeTempTree(workspace);
			if (rootDir !== undefined) await removeTempTree(rootDir);
		} finally {
			restoreSpawn();
		}
	}
}

/**
 * Fake runs that record themselves and then stay up until released. A child on a timer instead
 * would race the test: on a loaded machine it can exit before the test has looked.
 *
 * Launches are counted where they are made, at `Bun.spawn`. The handle alone isn't enough: on
 * Windows it is a bridge that exits before the run starts. So a launch has ended only when its
 * run has recorded its pid and that process is gone, or when the launcher itself failed.
 * @param witnessDir Where each child records itself. Its parent folder must already exist.
 * @returns The held runs, and the call that puts `Bun.spawn` back.
 */
function holdRuns(witnessDir: string): { held: HeldRuns; restoreSpawn: () => void } {
	mkdirSync(witnessDir);
	const releaseFile = `${witnessDir}.release`;
	const launches: Launch[] = [];
	const originalSpawn = Bun.spawn;
	Bun.spawn = ((command: unknown, options?: { env?: Record<string, string> }) => {
		const child = Reflect.apply(originalSpawn, Bun, [command, options]) as Launch['child'];
		const runId = options?.env?.[EXT_RUN_ID_ENV];
		if (runId) launches.push({ child, runId });
		return child;
	}) as typeof Bun.spawn;

	async function witnesses(): Promise<Witness[]> {
		const names = await readdir(witnessDir);
		return names
			.filter((name) => name.endsWith('.pid'))
			.map((name) => {
				const [runId = '', pid = ''] = name.split('.');
				return { pid: Number(pid), runId };
			});
	}

	async function spawnedIds(): Promise<string[]> {
		return (await witnesses()).map(({ runId }) => runId).sort();
	}

	/** What teardown still has to wait for, by run. */
	async function unsettled(): Promise<string[]> {
		const started = await witnesses();
		const running = started.filter(({ pid }) => isProcessAlive(pid));
		const unrecorded = started.map(({ runId }) => runId);
		const starting = launches.filter(({ child, runId }) => {
			const index = unrecorded.indexOf(runId);
			if (index === -1) return !launcherFailed(child);
			unrecorded.splice(index, 1);
			return false;
		});
		return [
			...running.map(({ pid, runId }) => `${runId} running as ${pid}`),
			...starting.map(({ runId }) => `${runId} not started yet`),
		];
	}

	return {
		held: {
			release: async (backstopMs) => {
				await writeFile(releaseFile, '');
				await waitForState({
					awaiting: 'every launched run to end',
					...(backstopMs === undefined ? {} : { backstopMs }),
					describe: (left) => left.join(', '),
					done: (left) => left.length === 0,
					read: unsettled,
				});
			},
			script: heldRunScript(witnessDir, releaseFile),
			spawnedIds,
			waitForSpawned: (expected) =>
				waitForState({
					awaiting: `${expected} spawned children`,
					describe: (ids) => `${ids.length} (${ids.join(', ') || 'none'})`,
					done: (ids) => ids.length >= expected,
					read: spawnedIds,
				}),
		},
		restoreSpawn: () => {
			Bun.spawn = originalSpawn;
		},
	};
}

function launcherFailed(child: Launch['child']): boolean {
	return child.signalCode !== null || (child.exitCode !== null && child.exitCode !== 0);
}

/**
 * The child never creates a folder, so one that starts after the tree is gone can't bring it back.
 * It also ends when the test process or the tree goes, so a crashed test leaves nothing running.
 */
function heldRunScript(witnessDir: string, releaseFile: string): string {
	const dir = JSON.stringify(witnessDir);
	return `
{
	const { existsSync } = await import('node:fs');
	const { writeFile } = await import('node:fs/promises');
	const { join } = await import('node:path');
	if (!existsSync(${dir})) process.exit(0);
	await writeFile(join(${dir}, process.env.${EXT_RUN_ID_ENV} + '.' + process.pid + '.pid'), '');
	const __testAlive = () => {
		try {
			process.kill(${process.pid}, 0);
			return true;
		} catch (error) {
			return error?.code === 'EPERM';
		}
	};
	const __held = () =>
		existsSync(${dir}) && !existsSync(${JSON.stringify(releaseFile)}) && __testAlive();
	while (__held()) await Bun.sleep(25);
}
`;
}
