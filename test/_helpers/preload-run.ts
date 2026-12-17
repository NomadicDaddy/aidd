import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PHASE_ENV } from '../../scripts/lib/test-run/admission.ts';
import { currentEndpointPlatform, type Endpoint } from '../../scripts/lib/test-run/endpoints.ts';
import {
	isolatedTestEnv,
	prepareIsolatedProfile,
} from '../../scripts/lib/test-run/isolated-profile.ts';
import { phaseMarkName, phaseMarksFor } from '../../scripts/lib/test-run/phase-marks.ts';
import { listenUnique, newRunToken, phaseName } from '../../scripts/lib/test-run/run-lock.ts';
import { acquireTestRunLock, type HeldRun, runEnvFor } from '../../scripts/lib/test-run-lock.ts';
import { testTempRootFor } from '../../scripts/lib/test-temp-root.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDirSync } from './temp.ts';

const repoRoot = join(import.meta.dir, '..', '..');

/** What the probe's own body saw of the `bun test` it started, in 'nested' mode. */
export interface NestedOutcome {
	readonly exitCode: number;
	/** Whether the outer run's live fixture survived the nested process. */
	readonly fixtureKept: boolean;
	readonly innerBodyRan: boolean;
	readonly stderr: string;
}

export interface PreloadRun {
	bodyRan: boolean;
	exitCode: number;
	nested?: NestedOutcome;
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
	 * - 'nested': as owned with an isolated profile, and the probe's body itself starts a `bun test`
	 *   on the same root with no env of its own, while the phase endpoint stays live;
	 * - 'token-only': the child carries the run's token and phase, but no phase endpoint exists;
	 * - 'lost-holder': the child carries a token for its root whose run no longer exists.
	 */
	readonly mode: 'direct' | 'late-phase' | 'lost-holder' | 'nested' | 'owned' | 'token-only';
	/** In 'nested' mode, the nested `bun test` gets TEMP, TMP and TMPDIR pointed here. */
	readonly nestedTempDir?: string;
	readonly phaseDelayMs?: number;
}

/**
 * Runs the real preload in a serial `bun test` on a throwaway root, and reports whether the probe
 * test's body ran. The root gets its own bunfig pointing at this checkout's preload, so the child's
 * checkout key is the throwaway root's, whatever run this test is part of.
 */
export async function runPreloadChild(options: PreloadRunOptions): Promise<PreloadRun> {
	const root = testTempDirSync('preload-run-');
	const files = writeProbe(root, options.mode === 'nested', options.nestedTempDir);
	const run = await runFor(root, options.mode);
	const gen = newRunToken();
	let phase: Endpoint | undefined;
	try {
		const child = Bun.spawn([process.execPath, 'test', './probe.test.ts'], {
			cwd: root,
			env: childEnv(root, options, run?.env, gen),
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
		const exitCode = await child.exited;
		const nested = existsSync(files.nested)
			? (JSON.parse(readFileSync(files.nested, 'utf8')) as NestedOutcome)
			: undefined;
		return { bodyRan: existsSync(files.sentinel), exitCode, ...(nested && { nested }), stderr };
	} finally {
		await phase?.close();
		// The child marked its phase when admitted on its own pid; run-tests clears it the same way.
		if (run?.held !== undefined) {
			phaseMarksFor(root).clear(phaseMarkName(run.held.key, run.held.token, gen));
		}
		await run?.held?.release();
		if (options.mode === 'nested') await removeTempTree(testTempRootFor(root));
	}
}

/** The child's env: the caller's, plus the run and, nested, an isolated profile. */
function childEnv(
	root: string,
	options: PreloadRunOptions,
	runEnv: Record<string, string> | undefined,
	gen: string,
): NodeJS.ProcessEnv {
	const base =
		options.mode === 'nested'
			? isolatedTestEnv(options.env, prepareIsolatedProfile(root))
			: options.env;
	return runEnv === undefined ? base : { ...base, ...runEnv, [PHASE_ENV]: gen };
}

/** Writes the probe test (and, nested, the test its body starts); returns the files it reports. */
function writeProbe(
	root: string,
	nested: boolean,
	tempDir: string | undefined,
): { nested: string; sentinel: string } {
	const preload = join(repoRoot, 'test', 'test-run-lock.preload.ts').replaceAll('\\', '/');
	writeFileSync(join(root, 'bunfig.toml'), `[test]\npreload = ["${preload}"]\n`);
	const at = (name: string): string => join(root, name).replaceAll('\\', '/');
	const files = { nested: at('nested.json'), sentinel: at('body-ran.txt') };
	const inner = at('inner-ran.txt');
	writeFileSync(
		join(root, 'inner.test.ts'),
		`import { writeFileSync } from 'node:fs';\nimport { test } from 'bun:test';\ntest('inner', () => writeFileSync(${JSON.stringify(inner)}, 'ran'));\n`,
	);
	const fixture = join(testTempRootFor(root), 'live-fixture').replaceAll('\\', '/');
	const body = nested ? nestedBody(files, inner, fixture, tempDir) : '';
	writeFileSync(
		join(root, 'probe.test.ts'),
		`import { existsSync, mkdirSync, writeFileSync } from 'node:fs';\nimport { test } from 'bun:test';\ntest('body', async () => {\n\twriteFileSync(${JSON.stringify(files.sentinel)}, 'ran');\n${body}}, 30_000);\n`,
	);
	return files;
}

/**
 * The probe body that starts a nested `bun test` as a test would: with no env of its own, or with
 * its temp folder redirected (Morticia #102609).
 */
function nestedBody(
	files: { nested: string },
	inner: string,
	fixture: string,
	tempDir: string | undefined,
): string {
	const temp = JSON.stringify(tempDir);
	const env =
		tempDir === undefined
			? 'process.env'
			: `{ ...process.env, TEMP: ${temp}, TMP: ${temp}, TMPDIR: ${temp} }`;
	return [
		`\tmkdirSync(${JSON.stringify(fixture)}, { recursive: true });`,
		`\tconst child = Bun.spawn([process.execPath, 'test', './inner.test.ts'], { env: ${env}, stderr: 'pipe', stdout: 'pipe' });`,
		'\tconst [stderr] = await Promise.all([new Response(child.stderr).text(), new Response(child.stdout).text()]);',
		'\tconst exitCode = await child.exited;',
		`\tconst outcome = { exitCode, fixtureKept: existsSync(${JSON.stringify(fixture)}), innerBodyRan: existsSync(${JSON.stringify(inner)}), stderr };`,
		`\twriteFileSync(${JSON.stringify(files.nested)}, JSON.stringify(outcome));`,
		'',
	].join('\n');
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
