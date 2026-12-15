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

export type FreshCopyResult = { ok: false; reason: string } | { ok: true };

/** `summary`, followed by the last non-empty line of stderr, which is where bun puts its error. */
function withLastLine(summary: string, stderr: string): string {
	const said = stderr
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '')
		.at(-1);
	return said === undefined ? summary : `${summary}: ${said}`;
}

function run(command: string[], cwd: string): { code: number; stderr: string } {
	const spawned = Bun.spawnSync(command, {
		cwd,
		stderr: 'pipe',
		stdout: 'inherit',
		windowsHide: true,
	});
	const stderr = spawned.stderr.toString();
	// The gate's own output is the evidence a reader needs, so it is shown as well as kept.
	if (stderr !== '') process.stderr.write(stderr);
	return { code: spawned.exitCode, stderr };
}

/** Why `bun install` failed, saying when the cause is the registry rather than the scaffold. */
export function describeInstallFailure(code: number, stderr: string): string {
	const summary = UNREACHABLE.test(stderr)
		? `bun install could not reach the package registry (exit ${code})`
		: `bun install exited ${code}`;
	return withLastLine(summary, stderr);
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
		if (install.code !== 0) {
			return { ok: false, reason: describeInstallFailure(install.code, install.stderr) };
		}
		const gate = run([process.execPath, 'run', 'smoke:qc'], copy);
		if (gate.code !== 0) {
			return {
				ok: false,
				reason: withLastLine(`its smoke:qc exited ${gate.code}`, gate.stderr),
			};
		}
		return { ok: true };
	} finally {
		await removeTempTree(copy);
	}
}
