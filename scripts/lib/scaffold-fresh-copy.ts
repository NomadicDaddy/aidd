/**
 * scaffold-fresh-copy.ts
 *
 * Gates the scaffold the way a new project meets it: copied into an empty folder outside the aidd
 * tree, installed with a plain `bun install`, then run through its own `smoke:qc`.
 *
 * Where it sits, scaffolding/frontend is an aidd workspace, so its packages resolve through aidd's
 * own install; a scaffold that only works inside aidd's tree passes there. And a copy laid over an
 * earlier install keeps that install's lockfile, which on 2026-12-04 left keep.md failing its first
 * smoke:qc until `bun install` ran (Phillip #84715). So the copy takes neither aidd's node_modules
 * nor any bun.lock, and resolves today's versions from the registry, as a new project does.
 *
 * Used by check-scaffold.ts, after the in-place smoke:qc.
 */
import { cpSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

/** Never copied: aidd's installed packages, and an install's lockfile. */
const LEFT_OUT = new Set(['bun.lock', 'node_modules']);

/** Bun's wording when the registry cannot be reached, so the failure is not blamed on the scaffold. */
const UNREACHABLE =
	/ConnectionRefused|ConnectionClosed|FailedToOpenSocket|ENOTFOUND|EAI_AGAIN|getaddrinfo|ETIMEDOUT|ECONNRESET|NetworkUnreachable/i;

/** Each step is stopped after this long, so a stalled registry fails the gate instead of hanging it. */
export const STEP_TIMEOUT_MS = 600_000;

export type FreshCopyResult = { ok: false; reason: string } | { ok: true };

/** How one step of the fresh copy ended. */
export interface StepOutcome {
	code: null | number;
	stderr: string;
	timedOut: boolean;
}

function run(command: string[], cwd: string): StepOutcome {
	const spawned = Bun.spawnSync(command, {
		cwd,
		stderr: 'pipe',
		stdout: 'inherit',
		timeout: STEP_TIMEOUT_MS,
		windowsHide: true,
	});
	const stderr = spawned.stderr.toString();
	// The gate's own output is the evidence a reader needs, so it is shown as well as kept.
	if (stderr !== '') process.stderr.write(stderr);
	return { code: spawned.exitCode, stderr, timedOut: spawned.exitedDueToTimeout === true };
}

/**
 * Why a step failed: a timeout or an unreachable registry is named as such, so neither is blamed
 * on the scaffold, and bun's own last line follows, since that is where it puts its error.
 */
export function describeStepFailure(step: string, outcome: StepOutcome): string {
	let summary = `${step} exited ${outcome.code}`;
	if (outcome.timedOut) {
		summary = `${step} timed out after ${STEP_TIMEOUT_MS / 1000} s`;
	} else if (step === 'bun install' && UNREACHABLE.test(outcome.stderr)) {
		summary = `bun install could not reach the package registry (exit ${outcome.code})`;
	}
	const said = outcome.stderr
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '')
		.at(-1);
	return said === undefined ? summary : `${summary}: ${said}`;
}

/**
 * Copies `scaffoldDir` into a new folder under `tempParent`, installs it and runs its smoke:qc. The
 * folder is removed afterwards, pass or fail.
 */
export async function gateFreshCopy(
	scaffoldDir: string,
	tempParent: string = tmpdir(),
): Promise<FreshCopyResult> {
	const copy = await mkdtemp(join(tempParent, 'aidd-scaffold-fresh-'));
	try {
		cpSync(scaffoldDir, copy, {
			filter: (source) => !LEFT_OUT.has(basename(source)),
			recursive: true,
		});
		const install = run([process.execPath, 'install'], copy);
		if (install.code !== 0 || install.timedOut) {
			return { ok: false, reason: describeStepFailure('bun install', install) };
		}
		const gate = run([process.execPath, 'run', 'smoke:qc'], copy);
		if (gate.code !== 0 || gate.timedOut) {
			return { ok: false, reason: describeStepFailure('its smoke:qc', gate) };
		}
		return { ok: true };
	} finally {
		await removeTempTree(copy);
	}
}
