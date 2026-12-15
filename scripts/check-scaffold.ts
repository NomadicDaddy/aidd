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
 * on its own (lib/scaffold-fresh-copy.ts), so a failure says which side broke.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';
import { parseArgs } from 'node:util';

import { gateFreshCopy } from './lib/scaffold-fresh-copy.ts';

const ROOT = resolve(import.meta.dir, '..');

const EXACT_PAIRS = [
	['.editorconfig', 'scaffolding/.editorconfig'],
	['.gitattributes', 'scaffolding/.gitattributes'],
	['.prettierignore', 'scaffolding/.prettierignore'],
	['frontend/eslint.config.js', 'scaffolding/frontend/eslint.config.js'],
	['scripts/require-bun.ts', 'scaffolding/scripts/require-bun.ts'],
] as const;

/**
 * Every path a scaffolded project needs to receive. Exported because `self-contained.ts` asks the
 * same question of the same list, and two hand-maintained copies of it is the shape that let the
 * hook directories drift apart: whoever adds a scaffold file updates the list they happened to
 * open. One list, two gates reading it.
 */
export const REQUIRED_SCAFFOLD_PATHS = [
	'scaffolding/.aidd/CHANGELOG.md',
	'scaffolding/.aidd/project-structure.md',
	'scaffolding/.aidd/project.md',
	'scaffolding/.editorconfig',
	'scaffolding/.gitattributes',
	'scaffolding/.gitignore',
	'scaffolding/.prettierignore',
	'scaffolding/.prettierrc',
	'scaffolding/eslint.config.js',
	'scaffolding/frontend/eslint.config.js',
	'scaffolding/frontend/index.html',
	'scaffolding/frontend/package.json',
	'scaffolding/frontend/src/App.tsx',
	'scaffolding/frontend/src/main.tsx',
	'scaffolding/frontend/tsconfig.json',
	'scaffolding/frontend/vite.config.ts',
	'scaffolding/package.json',
	'scaffolding/scripts/require-bun.ts',
	'scaffolding/tsconfig.json',
] as const;

interface JsonRecord {
	[key: string]: unknown;
}

function asRecord(value: unknown): JsonRecord | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: null;
}

function asStringRecord(value: unknown): null | Record<string, string> {
	const record = asRecord(value);
	if (record === null) return null;
	const entries = Object.entries(record);
	if (entries.some(([, item]) => typeof item !== 'string')) return null;
	return Object.fromEntries(entries) as Record<string, string>;
}

function parseJson(path: string): unknown {
	return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

export function findManifestParityProblems(rootValue: unknown, scaffoldValue: unknown): string[] {
	const problems: string[] = [];
	const root = asRecord(rootValue);
	const scaffold = asRecord(scaffoldValue);
	if (root === null || scaffold === null) return ['Both package manifests must be JSON objects.'];

	if (scaffold['packageManager'] !== root['packageManager']) {
		problems.push('scaffolding/package.json packageManager must match package.json.');
	}

	const rootEngines = asStringRecord(root['engines']);
	const scaffoldEngines = asStringRecord(scaffold['engines']);
	if (scaffoldEngines?.['bun'] !== rootEngines?.['bun']) {
		problems.push('scaffolding/package.json engines.bun must match package.json.');
	}

	const rootDependencies = asStringRecord(root['devDependencies']);
	const scaffoldDependencies = asStringRecord(scaffold['devDependencies']);
	if (rootDependencies === null || scaffoldDependencies === null) {
		problems.push('Both package manifests must define string-valued devDependencies.');
	} else {
		for (const [name, version] of Object.entries(scaffoldDependencies).sort(([a], [b]) =>
			a.localeCompare(b),
		)) {
			if (rootDependencies[name] !== version) {
				problems.push(
					`scaffolding/package.json devDependency ${name} must match package.json (${version} != ${rootDependencies[name] ?? 'missing'}).`,
				);
			}
		}
	}

	const scripts = asStringRecord(scaffold['scripts']);
	for (const name of ['format:check', 'lint', 'preinstall', 'smoke:qc', 'typecheck']) {
		if (scripts?.[name] === undefined) {
			problems.push(`scaffolding/package.json must define the ${name} script.`);
		}
	}

	return problems;
}

/**
 * A fresh project starts private at 0.1.0 (the fleet's first version), and takes its name from its
 * own folder when aidd copies the scaffold in (cli/src/metadata/scaffoldManifest.ts). A name here
 * would give every new project the same one.
 */
export function findScaffoldIdentityProblems(scaffoldValue: unknown): string[] {
	const scaffold = asRecord(scaffoldValue);
	if (scaffold === null) return ['scaffolding/package.json must be a JSON object.'];
	const problems: string[] = [];
	if (scaffold['private'] !== true) {
		problems.push('scaffolding/package.json must set "private": true.');
	}
	if (scaffold['version'] !== '0.1.0') {
		problems.push('scaffolding/package.json must set "version": "0.1.0".');
	}
	if ('name' in scaffold) {
		problems.push('scaffolding/package.json must not set a name; aidd names each copy.');
	}
	return problems;
}

/**
 * The scaffold's starter frontend is React 19, Vite and the React Compiler, the stack
 * frontend/eslint.config.js (a byte-identical copy of aidd's) is written for. Every package it
 * declares must carry aidd's own frontend version, so a fresh project starts on the versions
 * aidd's gate already proves together, and the scaffold never pins one aidd does not use. It
 * declares no packageManager or engines on purpose: the scaffold's root manifest carries the Bun
 * pin for the whole workspace, as findManifestParityProblems checks.
 */
export function findScaffoldFrontendProblems(
	ownerValue: unknown,
	scaffoldValue: unknown,
): string[] {
	const owner = asRecord(ownerValue);
	const scaffold = asRecord(scaffoldValue);
	if (owner === null || scaffold === null)
		return ['Both frontend manifests must be JSON objects.'];
	const problems: string[] = [];
	for (const field of ['dependencies', 'devDependencies']) {
		const ownerDeps = asStringRecord(owner[field]) ?? {};
		const scaffoldDeps = asStringRecord(scaffold[field]) ?? {};
		for (const [name, version] of Object.entries(scaffoldDeps)) {
			if (ownerDeps[name] !== version) {
				problems.push(
					`scaffolding/frontend/package.json ${field} ${name} must match frontend/package.json (${version} != ${ownerDeps[name] ?? 'missing'}).`,
				);
			}
		}
	}
	return problems;
}

function normalizedPrettierConfig(value: unknown): null | string {
	const config = asRecord(value);
	if (config === null) return null;
	const normalized = { ...config };
	delete normalized['tailwindStylesheet'];
	return JSON.stringify(normalized);
}

export function findScaffoldParityProblems(rootDir = ROOT): string[] {
	const problems: string[] = [];
	for (const path of REQUIRED_SCAFFOLD_PATHS) {
		if (!existsSync(join(rootDir, path))) problems.push(`${path} is missing.`);
	}

	for (const [owner, scaffold] of EXACT_PAIRS) {
		const ownerPath = join(rootDir, owner);
		const scaffoldPath = join(rootDir, scaffold);
		if (!existsSync(ownerPath)) {
			problems.push(`${owner} is missing, so ${scaffold} has no owner.`);
			continue;
		}
		if (!existsSync(scaffoldPath)) continue;
		if (!readFileSync(ownerPath).equals(readFileSync(scaffoldPath))) {
			problems.push(`${scaffold} must be byte-identical to ${owner}.`);
		}
	}

	try {
		const scaffoldManifest = parseJson(join(rootDir, 'scaffolding', 'package.json'));
		problems.push(
			...findManifestParityProblems(
				parseJson(join(rootDir, 'package.json')),
				scaffoldManifest,
			),
			...findScaffoldIdentityProblems(scaffoldManifest),
			...findScaffoldFrontendProblems(
				parseJson(join(rootDir, 'frontend', 'package.json')),
				parseJson(join(rootDir, 'scaffolding', 'frontend', 'package.json')),
			),
		);
	} catch (err) {
		problems.push(
			`Package manifest parsing failed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	try {
		const owner = normalizedPrettierConfig(parseJson(join(rootDir, '.prettierrc')));
		const scaffold = normalizedPrettierConfig(
			parseJson(join(rootDir, 'scaffolding', '.prettierrc')),
		);
		if (owner === null || scaffold === null || owner !== scaffold) {
			problems.push(
				'scaffolding/.prettierrc must match .prettierrc except for tailwindStylesheet.',
			);
		}
	} catch (err) {
		problems.push(
			`Prettier config parsing failed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	return problems;
}

export async function runScaffoldCheck(rootDir = ROOT): Promise<number> {
	const problems = findScaffoldParityProblems(rootDir);
	if (problems.length > 0) {
		console.error('[FAIL] Scaffold ownership and parity checks failed:\n');
		for (const problem of problems) console.error(`  - ${problem}`);
		return 1;
	}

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
	let root: string | undefined;
	try {
		root = parseArgs({
			args: Bun.argv.slice(2),
			options: { root: { type: 'string' } },
			strict: true,
		}).values.root;
	} catch (err) {
		console.error('[FAIL] usage: bun run check:scaffold [--root <dir>]');
		console.error(`- ${err instanceof Error ? err.message : err}`);
		exit(2);
	}
	exit(await runScaffoldCheck(root === undefined ? ROOT : resolve(root)));
}
