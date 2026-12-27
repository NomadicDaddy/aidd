#!/usr/bin/env bun
/**
 * check-scaffold.ts
 *
 * Enforces: the fresh-project scaffold is complete, byte-identical to the owners it copies, and
 * passes its own quality gate.
 *
 * A scaffolded project inherits its toolchain from `scaffolding/`, and nothing here is exercised by
 * this repository's own gates: `scaffolding/package.json` pins its own dependency versions,
 * `scaffolding/eslint.config.js` is a second copy of a config, and `scaffolding/tsconfig.json` is
 * read by no build in this tree. Drift is therefore invisible until a brand-new project fails its
 * first `smoke:qc`, which is the worst moment to discover it. The last steps run the scaffold's own
 * `smoke:qc` for that reason: file parity says the copies match, and only running them says they
 * work. It runs twice: where the scaffold sits, and in a fresh copy outside the aidd tree installed
 * on its own (lib/scaffold-fresh-copy.ts), so a failure says which side broke. The fast gate runs
 * only the comparison (`--parity-only`), so a package update that forgets the scaffold can't be
 * committed.
 */
import { join, resolve } from 'node:path';
import { exit } from 'node:process';
import { parseArgs } from 'node:util';

import { gateFreshCopy } from './lib/scaffold-fresh-copy.ts';
import {
	EXACT_PAIRS,
	findScaffoldParityProblems,
	REQUIRED_SCAFFOLD_PATHS,
} from './lib/scaffold-parity.ts';

const ROOT = resolve(import.meta.dir, '..');

/** The comparison alone, for the fast gate: it reads files and starts nothing. */
function runParityCheck(rootDir: string): number {
	const problems = findScaffoldParityProblems(rootDir);
	if (problems.length > 0) {
		console.error('[FAIL] Scaffold ownership and parity checks failed:\n');
		for (const problem of problems) console.error(`  - ${problem}`);
		return 1;
	}
	console.log(
		`[OK] check:scaffold parity -- ${REQUIRED_SCAFFOLD_PATHS.length} scaffold path(s) present, ${EXACT_PAIRS.length} owner pair(s) identical, package versions match.`,
	);
	return 0;
}

export async function runScaffoldCheck(rootDir = ROOT): Promise<number> {
	const parity = runParityCheck(rootDir);
	if (parity !== 0) return parity;

	const scaffoldDir = join(rootDir, 'scaffolding');
	const result = Bun.spawnSync([process.execPath, 'run', 'smoke:qc'], {
		cwd: scaffoldDir,
		stderr: 'inherit',
		stdout: 'inherit',
		windowsHide: true,
	});
	if (!result.success) {
		console.error(
			`[FAIL] The scaffold's own smoke:qc exited ${result.exitCode} where it sits.`,
		);
		return 1;
	}

	// Where it sits, the scaffold resolves through aidd's install; a new project has only its own.
	const fresh = await gateFreshCopy(scaffoldDir);
	if (!fresh.ok) {
		console.error(
			`[FAIL] A fresh copy of the scaffold, installed on its own: ${fresh.reason}.`,
		);
		return 1;
	}

	console.log(
		`[OK] check:scaffold — ${REQUIRED_SCAFFOLD_PATHS.length} scaffold path(s) present, ${EXACT_PAIRS.length} owner pair(s) identical, the scaffold's own smoke:qc passed where it sits and in a fresh copy installed on its own, with no lockfile.`,
	);
	return 0;
}

if (import.meta.main) {
	let values: { 'parity-only'?: boolean | undefined; root?: string | undefined };
	try {
		({ values } = parseArgs({
			args: Bun.argv.slice(2),
			options: { 'parity-only': { type: 'boolean' }, root: { type: 'string' } },
			strict: true,
		}));
	} catch (err) {
		console.error('[FAIL] usage: bun run check:scaffold [--parity-only] [--root <dir>]');
		console.error(`- ${err instanceof Error ? err.message : err}`);
		exit(2);
	}
	const root = values.root === undefined ? ROOT : resolve(values.root);
	exit(values['parity-only'] === true ? runParityCheck(root) : await runScaffoldCheck(root));
}
