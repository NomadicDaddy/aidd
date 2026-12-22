import { appendFileSync, closeSync, existsSync, openSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
	describeFrontendStaleness,
	evaluateFrontendStaleness,
	frontendInputsChangedSince,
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

/** A build is retried once when an input changes while it runs, then refused. */
const BUILD_ATTEMPTS = 2;

type FrontendPrepared =
	| { builtFrom: number; kind: 'built'; line: string }
	| { kind: 'current' }
	| { kind: 'refused'; line: string };

export interface FrontendBuildDeps {
	/** Runs the frontend build into `frontend/<outDirName>`; resolves to its exit code. */
	build: (outDirName: string) => Promise<number>;
	/** Build inputs modified at or after `sinceMs`. */
	changedSince: (rootDir: string, sinceMs: number) => Promise<string[]>;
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
export const defaultChangedSince: FrontendBuildDeps['changedSince'] = frontendInputsChangedSince;

const REMEDY = `${BUILD_LOG_NOTE}; fix the build, check it with bun run build:frontend`;

/**
 * One build into dist.next, checked: it must exit 0, leave a fresh dist.next, and no input may
 * have changed since it began. A build's index.html is written after it reads its inputs, so an
 * edit during the build is older than index.html and only the start time shows it. Resolves to
 * the start time, the inputs that changed during the build, or why the build is refused.
 */
async function buildOnce(
	rootDir: string,
	deps: FrontendBuildDeps,
): Promise<{ changed: string[]; startedAt: number } | { refused: string }> {
	const nextDir = join(rootDir, 'frontend', NEXT_DIST);
	rmSync(nextDir, { force: true, recursive: true });
	const startedAt = Date.now();
	const exitCode = await deps.build(NEXT_DIST);
	if (exitCode !== 0) return { refused: `frontend build exited ${exitCode}` };
	const built = await deps.evaluate(rootDir, nextDir);
	if (built.status !== 'fresh') {
		const unusable = describeFrontendStaleness(built);
		return {
			refused: `frontend build exited 0 but is not usable: ${unusable}; ${NEXT_DIST} kept`,
		};
	}
	return { changed: await deps.changedSince(rootDir, startedAt), startedAt };
}

/** What a refused build leaves running, before or after the old backend stopped. */
function panelOnRefusal(afterStop: boolean): string {
	if (afterStop) {
		return 'frontend/dist is unchanged, but the old backend has stopped, so the panel is down';
	}
	return 'the running panel and frontend/dist are unchanged';
}

/**
 * Builds a fresh dist beside the live one when the live one is stale or missing. `afterStop`
 * says the old backend has already stopped, so a refusal leaves the panel down.
 */
export async function prepareFrontend(
	rootDir: string,
	deps: FrontendBuildDeps,
	afterStop = false,
): Promise<FrontendPrepared> {
	const live = await deps.evaluate(rootDir);
	if (live.status === 'fresh' || live.status === 'production') return { kind: 'current' };

	const why = describeFrontendStaleness(live);
	const panel = panelOnRefusal(afterStop);
	let changed: string[] = [];
	for (let attempt = 0; attempt < BUILD_ATTEMPTS; attempt += 1) {
		const result = await buildOnce(rootDir, deps);
		if ('refused' in result) {
			return { kind: 'refused', line: `${result.refused}; ${panel} (${why}); ${REMEDY}` };
		}
		if (result.changed.length === 0) {
			return {
				builtFrom: result.startedAt,
				kind: 'built',
				line: `rebuilt the frontend: ${why}`,
			};
		}
		changed = result.changed;
	}
	const moving = `inputs changed during each of ${BUILD_ATTEMPTS} builds: ${changed.join(', ')}`;
	return { kind: 'refused', line: `${moving}; ${panel}; start again once they settle` };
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
	changedSince: FrontendBuildDeps['changedSince'],
	builtFrom: number,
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
	// Since the build began, not since index.html: the build reads its inputs before writing it.
	const changed = await changedSince(rootDir, builtFrom);
	if (changed.length > 0) {
		const during = `inputs changed since the build began: ${changed.join(', ')}`;
		return { kind: 'failed', line: `${during}; the new dist stays in place; ${down}` };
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
	return (await settleAfterStop(rootDir, logsDir, deps, frontend)) ? deps.start() : 1;
}

/**
 * After the old backend stops: swap a built dist in, or check again a dist that was current,
 * since an input can change while the old backend stops. False when the start is refused.
 */
async function settleAfterStop(
	rootDir: string,
	logsDir: string,
	deps: StartStepDeps,
	prepared: Exclude<FrontendPrepared, { kind: 'refused' }>,
): Promise<boolean> {
	const frontend =
		prepared.kind === 'current' ? await prepareFrontend(rootDir, deps, true) : prepared;
	if (frontend.kind === 'refused') {
		retainStartLine(logsDir, `refused: ${frontend.line}`);
		return false;
	}
	if (frontend.kind === 'current') return true;
	const swap = await swapFrontend(rootDir, deps.changedSince, frontend.builtFrom);
	if (swap.kind === 'failed') {
		retainStartLine(logsDir, `refused: ${swap.line}`);
		return false;
	}
	retainStartLine(logsDir, frontend.line);
	if (swap.line !== null) retainStartLine(logsDir, swap.line);
	return true;
}
