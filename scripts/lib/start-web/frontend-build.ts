import { appendFileSync, closeSync, existsSync, openSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
	describeFrontendStaleness,
	evaluateFrontendStaleness,
	type FrontendStalenessResult,
} from '../../../backend/src/frontendStaleness.ts';

/**
 * start:web's frontend step: a stale or missing `frontend/dist` is rebuilt before the backend
 * starts, so the panel never serves a bundle older than its source.
 *
 * The build goes to `frontend/dist.next` while the old backend keeps serving, and is checked
 * there. Only a usable, fresh build gets as far as stopping the old backend; a failed one leaves
 * the running panel and its dist exactly as they were. After the stop, `dist` moves to
 * `dist.old`, `dist.next` moves to `dist`, and the inputs are checked once more for an edit made
 * during the switch. Each way out after the stop says what is left on disk (`swapFrontend`).
 */
const NEXT_DIST = 'dist.next';
const OLD_DIST = 'dist.old';
/** The build's own output, replaced by each build, under logs/. */
const FRONTEND_BUILD_LOG = 'frontend-build.log';
const BUILD_LOG_NOTE = `build output in logs/${FRONTEND_BUILD_LOG}`;

type FrontendPrepared =
	{ kind: 'built'; line: string } | { kind: 'current' } | { kind: 'refused'; line: string };

export interface FrontendBuildDeps {
	/** Runs the frontend build into `frontend/<outDirName>`; resolves to its exit code. */
	build: (outDirName: string) => Promise<number>;
	evaluate: (rootDir: string, distDir?: string) => Promise<FrontendStalenessResult>;
}

/** The real build: the frontend's own `build` script, its Vite step pointed at `outDirName`. */
export function runFrontendBuild(
	rootDir: string,
	logsDir: string,
	env: Record<string, string | undefined>,
): (outDirName: string) => Promise<number> {
	return async (outDirName) => {
		const fd = openSync(join(logsDir, FRONTEND_BUILD_LOG), 'w');
		try {
			const proc = Bun.spawn([process.execPath, 'run', 'build', '--outDir', outDirName], {
				cwd: join(rootDir, 'frontend'),
				env,
				stderr: fd,
				stdin: 'ignore',
				stdout: fd,
				windowsHide: true,
			});
			return (await proc.exited) ?? 1;
		} finally {
			closeSync(fd);
		}
	};
}

export const defaultEvaluate: FrontendBuildDeps['evaluate'] = evaluateFrontendStaleness;

/** Builds a fresh dist beside the live one when the live one is stale or missing. */
export async function prepareFrontend(
	rootDir: string,
	deps: FrontendBuildDeps,
): Promise<FrontendPrepared> {
	const live = await deps.evaluate(rootDir);
	if (live.status === 'fresh' || live.status === 'production') return { kind: 'current' };

	const why = describeFrontendStaleness(live);
	const unchanged = `the running panel and frontend/dist are unchanged (${why})`;
	const remedy = `${BUILD_LOG_NOTE}; fix the build, check it with bun run build:frontend`;
	const nextDir = join(rootDir, 'frontend', NEXT_DIST);
	rmSync(nextDir, { force: true, recursive: true });
	const exitCode = await deps.build(NEXT_DIST);
	if (exitCode !== 0) {
		return {
			kind: 'refused',
			line: `frontend build exited ${exitCode}; ${unchanged}; ${remedy}`,
		};
	}
	const built = await deps.evaluate(rootDir, nextDir);
	if (built.status !== 'fresh') {
		const unusable = `frontend build exited 0 but is not usable: ${describeFrontendStaleness(built)}`;
		return {
			kind: 'refused',
			line: `${unusable}; ${unchanged}; ${NEXT_DIST} is kept to inspect; ${remedy}`,
		};
	}
	return { kind: 'built', line: `rebuilt the frontend: ${why}` };
}

type FrontendSwap = { kind: 'failed'; line: string } | { kind: 'swapped'; line: null | string };

function errorCode(error: unknown): string {
	return (error as NodeJS.ErrnoException).code ?? 'unknown error';
}

function moveBack(from: string, to: string): string {
	try {
		renameSync(from, to);
		return 'the previous dist is back in place';
	} catch (err) {
		return `the previous dist could not be moved back (${errorCode(err)}) and is at ${from}`;
	}
}

/** Clears a leftover dist.old and moves dist there; null when done, else the error code. */
function moveDistAside(dist: string, oldDir: string): null | string {
	try {
		rmSync(oldDir, { force: true, recursive: true });
		if (existsSync(dist)) renameSync(dist, oldDir);
		return null;
	} catch (err) {
		return errorCode(err);
	}
}

function removeOldDist(oldDir: string): FrontendSwap {
	try {
		rmSync(oldDir, { force: true, recursive: true });
		return { kind: 'swapped', line: null };
	} catch (err) {
		const line = `could not remove ${OLD_DIST} (${errorCode(err)}); the next start removes it`;
		return { kind: 'swapped', line };
	}
}

/**
 * Swaps the built dist in, after the old backend has stopped. Every failure here leaves the panel
 * down, since the old backend is already gone; its line says what is on disk.
 */
export async function swapFrontend(
	rootDir: string,
	evaluate: FrontendBuildDeps['evaluate'],
): Promise<FrontendSwap> {
	const frontendDir = join(rootDir, 'frontend');
	const dist = join(frontendDir, 'dist');
	const oldDir = join(frontendDir, OLD_DIST);
	const down = 'the panel is down; run start:web again';
	const hadDist = existsSync(dist);
	const asideError = moveDistAside(dist, oldDir);
	if (asideError !== null) {
		const line = `could not move frontend/dist aside (${asideError}); nothing moved; ${down}`;
		return { kind: 'failed', line };
	}
	try {
		renameSync(join(frontendDir, NEXT_DIST), dist);
	} catch (err) {
		const back = hadDist ? moveBack(oldDir, dist) : 'there was no previous dist';
		const line = `could not move ${NEXT_DIST} into place (${errorCode(err)}); ${back}; ${down}`;
		return { kind: 'failed', line };
	}
	const after = await evaluate(rootDir);
	if (after.status !== 'fresh') {
		const changed = `an input changed during the restart (${describeFrontendStaleness(after)})`;
		return { kind: 'failed', line: `${changed}; the new dist stays in place; ${down}` };
	}
	return removeOldDist(oldDir);
}

/** Appends one dated line to logs/start-web.log, which every start keeps, and echoes it. */
export function retainStartLine(logsDir: string, line: string): void {
	appendFileSync(join(logsDir, 'start-web.log'), `${new Date().toISOString()} ${line}\n`, 'utf8');
	console.error(`start:web: ${line}`);
}

interface StartStepDeps extends FrontendBuildDeps {
	/** Starts the new backend; resolves to start:web's exit code. */
	start: () => Promise<number>;
	/** Stops the backend being replaced; false when it is still there. */
	stopOld: () => Promise<boolean>;
}

/**
 * start:web after it holds its lock: bring the frontend up to date, stop the old backend, swap
 * the build in, start. Resolves to the exit code; every refusal is retained in logs/start-web.log.
 */
export async function runStartSteps(
	rootDir: string,
	logsDir: string,
	deps: StartStepDeps,
): Promise<number> {
	const frontend = await prepareFrontend(rootDir, deps);
	if (frontend.kind === 'refused') {
		retainStartLine(logsDir, `refused: ${frontend.line}`);
		return 1;
	}
	if (!(await deps.stopOld())) {
		retainStartLine(
			logsDir,
			'refused: the running backend did not stop; frontend/dist unchanged',
		);
		return 1;
	}
	if (frontend.kind === 'built') {
		const swap = await swapFrontend(rootDir, deps.evaluate);
		if (swap.kind === 'failed') {
			retainStartLine(logsDir, `refused: ${swap.line}`);
			return 1;
		}
		retainStartLine(logsDir, frontend.line);
		if (swap.line !== null) retainStartLine(logsDir, swap.line);
	}
	return deps.start();
}
