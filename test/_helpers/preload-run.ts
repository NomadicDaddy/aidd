import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PHASE_ENV } from '../../scripts/lib/test-run/admission.ts';
import { currentEndpointPlatform, type Endpoint } from '../../scripts/lib/test-run/endpoints.ts';
import { listenUnique, newRunToken, phaseName } from '../../scripts/lib/test-run/run-lock.ts';
import { acquireTestRunLock, type HeldRun, runEnvFor } from '../../scripts/lib/test-run-lock.ts';
import { testTempDirSync } from './temp.ts';

const repoRoot = join(import.meta.dir, '..', '..');

export interface PreloadRun {
	bodyRan: boolean;
	exitCode: number;
	stderr: string;
}

export interface PreloadRunOptions {
	/** The environment the child starts with, before any run token is added. */
	readonly env: NodeJS.ProcessEnv;
	/**
	 * How the child relates to a run on its throwaway root:
	 * - 'direct': no run and no token;
	 * - 'owned': this process holds the run and publishes the child's phase endpoint;
	 * - 'late-phase': as owned, but the phase endpoint appears `phaseDelayMs` after the spawn;
	 * - 'token-only': the child carries the run's token and phase, but no phase endpoint exists
	 *   (a nested `bun test` started without an env of its own);
	 * - 'lost-holder': the child carries a token for its root whose run no longer exists.
	 */
	readonly mode: 'direct' | 'late-phase' | 'lost-holder' | 'owned' | 'token-only';
	readonly phaseDelayMs?: number;
}

/**
 * Runs the real preload in a `bun test` on a throwaway root, and reports whether the probe test's
 * body ran. The root gets its own bunfig pointing at this checkout's preload, so the child's
 * checkout key is the throwaway root's, whatever run this test is part of.
 */
export async function runPreloadChild(options: PreloadRunOptions): Promise<PreloadRun> {
	const root = testTempDirSync('preload-run-');
	const preload = join(repoRoot, 'test', 'test-run-lock.preload.ts').replaceAll('\\', '/');
	writeFileSync(join(root, 'bunfig.toml'), `[test]\npreload = ["${preload}"]\n`);
	const sentinel = join(root, 'body-ran.txt').replaceAll('\\', '/');
	writeFileSync(
		join(root, 'probe.test.ts'),
		`import { writeFileSync } from 'node:fs';\nimport { test } from 'bun:test';\ntest('body', () => writeFileSync('${sentinel}', 'ran'));\n`,
	);
	const run = await runFor(root, options.mode);
	const gen = newRunToken();
	let phase: Endpoint | undefined;
	try {
		const env =
			run === undefined ? options.env : { ...options.env, ...run.env, [PHASE_ENV]: gen };
		const child = Bun.spawn([process.execPath, 'test', './probe.test.ts'], {
			cwd: root,
			env,
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		if (run?.held !== undefined && options.mode !== 'token-only') {
			if (options.mode === 'late-phase') await Bun.sleep(options.phaseDelayMs ?? 1_000);
			phase = await listenUnique(
				phaseName(run.held.key, run.held.token, gen, child.pid),
				currentEndpointPlatform(),
			);
		}
		const [stderr] = await Promise.all([
			new Response(child.stderr).text(),
			new Response(child.stdout).text(),
		]);
		return { bodyRan: existsSync(sentinel), exitCode: await child.exited, stderr };
	} finally {
		await phase?.close();
		await run?.held?.release();
	}
}

/** The run (if any) the child's env names, and the lock this process holds for it. */
async function runFor(
	root: string,
	mode: PreloadRunOptions['mode'],
): Promise<undefined | { env: Record<string, string>; held?: HeldRun }> {
	if (mode === 'direct') return undefined;
	const acquisition = await acquireTestRunLock(root);
	if (acquisition.kind !== 'held')
		throw new Error(`could not take the throwaway root lock: ${acquisition.reason}`);
	const env = runEnvFor(acquisition.run);
	if (mode !== 'lost-holder') return { env, held: acquisition.run };
	await acquisition.run.release();
	return { env };
}
