import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { webLogger } from './logger.ts';

/**
 * The web backend serves the prebuilt frontend from `frontend/dist`, read from disk per request.
 * `start:web` rebuilds a stale or missing dist before it starts the backend
 * (scripts/lib/start-web/frontend-build.ts); `backend start` does not, so it warns here instead.
 *
 * A deployment that carries only `frontend/dist` and no `frontend/src` has nothing to compare
 * against, so the absence of `frontend/src` is the discriminator for the production path: there
 * the dist is intentionally prebuilt and nothing is checked.
 */
export type FrontendStalenessResult =
	| {
			builtAt: Date;
			distDir: string;
			newerInputs: string[];
			newestInputAt: Date;
			status: 'stale';
	  }
	| { distDir: string; status: 'missing' }
	| { status: 'fresh' }
	| { status: 'production' };

/**
 * Everything the frontend build reads, as root-relative globs. It covers every input of the
 * gate's `build:frontend` step (test/backend/frontend-staleness.test.ts holds the two together),
 * `frontend/public` included, which the build copies into the dist.
 */
export const FRONTEND_BUILD_INPUTS = [
	'bun.lock',
	'frontend/buildRevision.ts',
	'frontend/index.html',
	'frontend/package.json',
	'frontend/public/**/*',
	'frontend/releaseBuildPlugin.ts',
	'frontend/src/**/*',
	'frontend/tsconfig.json',
	'frontend/vite.config.ts',
	'package.json',
	'scripts/build-frontend-gate.ts',
	'scripts/lib/bundle-artifact-hash.ts',
	'scripts/lib/release-build.ts',
	'shared/package.json',
	'shared/src/**/*.ts',
	'shared/tsconfig.json',
] as const;

/** The build inputs under `rootDir` whose modification time `counts`, newest first. */
async function inputsWhere(
	rootDir: string,
	counts: (mtimeMs: number) => boolean,
): Promise<{ at: number; path: string }[]> {
	const newer: { at: number; path: string }[] = [];
	for (const pattern of FRONTEND_BUILD_INPUTS) {
		for await (const path of new Bun.Glob(pattern).scan({ cwd: rootDir, onlyFiles: true })) {
			// A file removed mid-walk just doesn't count.
			const info = await stat(join(rootDir, path)).catch(() => null);
			if (info && counts(info.mtimeMs)) {
				newer.push({ at: info.mtimeMs, path: path.replaceAll('\\', '/') });
			}
		}
	}
	return newer.sort((left, right) => right.at - left.at);
}

/**
 * The build inputs modified at or after `sinceMs`, newest first. start:web takes the time before
 * a build begins and asks this afterwards: an input edited while the build ran is older than the
 * index.html the build writes at its end, so only the start time reveals it.
 */
export async function frontendInputsChangedSince(
	rootDir: string,
	sinceMs: number,
): Promise<string[]> {
	const changed = await inputsWhere(rootDir, (mtimeMs) => mtimeMs >= sinceMs);
	return changed.map((input) => input.path);
}

/**
 * Whether the dist at `distDir` (default `frontend/dist`) was built from the current inputs.
 *
 * The reference is the dist's `index.html`, which every build writes after it has read its
 * inputs. It is never the oldest file in the dist: the build copies `frontend/public` with each
 * file's own modified time kept, so a fresh dist holds files months older than any input. The
 * dist is stale when any input is strictly newer than `index.html`; a tie counts as fresh.
 * Does no I/O beyond stat and directory reads, and never builds.
 */
export async function evaluateFrontendStaleness(
	rootDir: string,
	distDir: string = join(rootDir, 'frontend', 'dist'),
): Promise<FrontendStalenessResult> {
	if (!existsSync(join(rootDir, 'frontend', 'src'))) return { status: 'production' };

	const built = await stat(join(distDir, 'index.html')).catch(() => null);
	if (!built) return { distDir, status: 'missing' };

	const newer = await inputsWhere(rootDir, (mtimeMs) => mtimeMs > built.mtimeMs);
	const newest = newer[0];
	if (newest === undefined) return { status: 'fresh' };
	return {
		builtAt: built.mtime,
		distDir,
		newerInputs: newer.map((input) => input.path),
		newestInputAt: new Date(newest.at),
		status: 'stale',
	};
}

/** Inputs a diagnostic names before it summarises the rest as a count. */
const NAMED_INPUTS = 10;

/** One line naming why a dist is not usable as it stands, for logs and refusals. */
export function describeFrontendStaleness(result: FrontendStalenessResult): string {
	if (result.status === 'missing') return `${result.distDir} has no index.html`;
	if (result.status !== 'stale') return `${result.status} frontend`;
	const named = result.newerInputs.slice(0, NAMED_INPUTS).join(', ');
	const more = result.newerInputs.length - NAMED_INPUTS;
	return (
		`${result.distDir} was built ${result.builtAt.toISOString()}; newer inputs, newest ` +
		`${result.newestInputAt.toISOString()}: ${named}${more > 0 ? ` and ${more} more` : ''}`
	);
}

/**
 * Evaluate frontend staleness and, when the served dist is missing or older than its inputs, emit
 * a startup warning (structured via pino and on the console) saying how to rebuild. Silent on
 * the fresh and production paths.
 */
export async function warnIfFrontendStale(rootDir: string): Promise<FrontendStalenessResult> {
	const result = await evaluateFrontendStaleness(rootDir);
	if (result.status !== 'missing' && result.status !== 'stale') return result;
	const reason = describeFrontendStaleness(result);
	webLogger.warn({ reason }, 'served frontend/dist is not current; run bun run build:frontend');
	console.warn(
		`WARNING: the served frontend is not current: ${reason}.\n` +
			'  The browser UI will not reflect it until you rebuild (start:web does this itself):\n' +
			'    bun run build:frontend',
	);
	return result;
}
