import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	defaultChangedSince,
	defaultEvaluate,
	type FrontendBuildDeps,
	runStartSteps,
} from '../../scripts/lib/start-web/frontend-build.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { nextMillisecond } from './clock.ts';
import { testTempDirSync } from './temp.ts';

// Times in epoch seconds, all in the past, so nothing a fixture writes counts as changed since a
// build began. The public icon keeps its source's old time when the build copies it, as Vite's
// copy does on Windows, so the oldest file in a fresh dist is older than every input.
export const PUBLIC_AT = 1_600_000_000;
export const SOURCE_AT = 1_700_000_000;
export const BEFORE_SOURCE = SOURCE_AT - 100;
export const AFTER_SOURCE = SOURCE_AT + 100;

const roots: string[] = [];

/** Removes every checkout made since the last call; for afterEach. */
export async function removeCheckouts(): Promise<void> {
	for (const root of roots.splice(0)) await removeTempTree(root);
}

/** Now, in epoch seconds, plus `ahead`: what an edit made during a build or a stop is dated. */
export function nowSeconds(ahead = 0): number {
	return Date.now() / 1000 + ahead;
}

export function writeAt(path: string, contents: string, at: number): void {
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, contents, 'utf8');
	utimesSync(path, at, at);
}

/**
 * An edit to frontend/src/main.tsx made now, as an editor or a landing would make it. It gets a
 * millisecond of its own: start:web can't tell which came first within one, and builds again.
 */
export async function editSource(root: string): Promise<void> {
	await nextMillisecond();
	writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 9;', nowSeconds());
	await nextMillisecond();
}

/** A checkout with source, an old public icon, and a dist whose index.html is dated `builtAt`. */
export function checkout(builtAt: null | number): string {
	const root = testTempDirSync('aidd-start-web-frontend-');
	roots.push(root);
	writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 1;', SOURCE_AT);
	writeAt(join(root, 'frontend', 'public', 'favicon.ico'), 'icon', PUBLIC_AT);
	if (builtAt !== null) {
		writeAt(join(root, 'frontend', 'dist', 'index.html'), 'old bundle', builtAt);
		writeAt(join(root, 'frontend', 'dist', 'favicon.ico'), 'icon', PUBLIC_AT);
	}
	return root;
}

export function distIndex(root: string): string {
	return readFileSync(join(root, 'frontend', 'dist', 'index.html'), 'utf8');
}

export type BuildOutcome = 'fails' | 'no-index' | 'ok' | 'stale';

/**
 * A build that writes `frontend/<outDir>` the way Vite does, or fails the way it's told to. The
 * first `editingBuilds` builds see an input edited while they run, before they write index.html,
 * which is the order a real build has.
 */
export function fakeBuild(
	root: string,
	outcome: BuildOutcome,
	calls: string[],
	editingBuilds = 0,
): FrontendBuildDeps {
	let edits = editingBuilds;
	return {
		build: async (outDirName) => {
			calls.push(outDirName);
			if (outcome === 'fails') return 1;
			if (edits > 0) {
				edits -= 1;
				await editSource(root);
			}
			const out = join(root, 'frontend', outDirName);
			writeAt(join(out, 'favicon.ico'), 'icon', PUBLIC_AT);
			if (outcome !== 'no-index') {
				const at = outcome === 'stale' ? BEFORE_SOURCE : nowSeconds(1);
				writeAt(join(out, 'index.html'), 'new bundle', at);
			}
			return 0;
		},
		changedSince: defaultChangedSince,
		evaluate: defaultEvaluate,
	};
}

/**
 * Drives the whole start step with the stop and the spawn recorded instead of run. `duringStop`
 * runs while the old backend stops.
 */
export async function start(root: string, outcome: BuildOutcome, duringStop?: () => Promise<void>) {
	const logs = join(root, 'logs');
	mkdirSync(logs, { recursive: true });
	const steps: string[] = [];
	const exitCode = await runStartSteps(root, logs, {
		...fakeBuild(root, outcome, steps),
		start: async () => {
			steps.push('start');
			return 0;
		},
		stopOld: async () => {
			steps.push('stop');
			await duringStop?.();
			return true;
		},
	});
	const log = join(logs, 'start-web.log');
	return { exitCode, log: existsSync(log) ? readFileSync(log, 'utf8') : '', steps };
}
