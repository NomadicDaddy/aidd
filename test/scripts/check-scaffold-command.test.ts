import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { REQUIRED_SCAFFOLD_PATHS } from '../../scripts/lib/scaffold-parity.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

const REPO = resolve(import.meta.dir, '..', '..');

/** Owner files the scaffold must copy byte for byte; the fixture gives both sides the same body. */
const OWNED = [
	'.editorconfig',
	'.gitattributes',
	'.prettierignore',
	'frontend/eslint.config.js',
	'scripts/require-bun.ts',
];

function put(root: string, path: string, body: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), body);
}

/**
 * An aidd-shaped tree whose scaffold passes every parity check and has no dependencies, so its
 * install needs no registry. The scaffold's smoke:qc runs scaffolding/check.ts, which the caller
 * writes.
 */
function writeFixture(root: string, check: string): void {
	for (const path of REQUIRED_SCAFFOLD_PATHS) put(root, path, '\n');
	for (const path of OWNED) {
		put(root, path, '\n');
		put(root, `scaffolding/${path}`, '\n');
	}
	const pins = { engines: { bun: '>=1.0.0' }, packageManager: 'bun@1.4.5' };
	put(root, 'package.json', JSON.stringify({ devDependencies: {}, ...pins }));
	put(
		root,
		'scaffolding/package.json',
		JSON.stringify({
			devDependencies: {},
			...pins,
			private: true,
			scripts: {
				'format:check': 'bun check.ts',
				lint: 'bun check.ts',
				preinstall: 'bun scripts/require-bun.ts',
				'smoke:qc': 'bun check.ts',
				typecheck: 'bun check.ts',
			},
			version: '0.1.0',
		}),
	);
	put(root, 'frontend/package.json', '{}');
	put(root, 'scaffolding/frontend/package.json', '{}');
	put(root, '.prettierrc', '{}');
	put(root, 'scaffolding/.prettierrc', '{}');
	put(root, 'scaffolding/check.ts', check);
}

describe('bun run check:scaffold against a fixture', () => {
	let root: string;
	let fixture: string;
	let temp: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'aidd-check-scaffold-'));
		fixture = join(root, 'repo');
		temp = join(root, 'temp');
		mkdirSync(temp);
	});

	afterEach(async () => {
		await removeTempTree(root);
	});

	/** Runs the real command; the child's temp folder is `temp`, so leftovers can be seen. */
	function checkScaffold(...flags: string[]): {
		code: null | number;
		stderr: string;
		stdout: string;
	} {
		const result = Bun.spawnSync(
			[process.execPath, 'run', 'check:scaffold', '--root', fixture, ...flags],
			{
				cwd: REPO,
				env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
				stderr: 'pipe',
				stdout: 'pipe',
				windowsHide: true,
			},
		);
		return {
			code: result.exitCode,
			stderr: result.stderr.toString(),
			stdout: result.stdout.toString(),
		};
	}

	test('refuses a scaffold that passes where it sits but fails once copied and installed', () => {
		// Stands for a type or package that resolves only through aidd's tree, above the scaffold.
		put(fixture, 'outside.ts', 'export const reached = true;\n');
		writeFixture(
			fixture,
			"import { reached } from '../outside.ts';\nif (!reached) process.exit(1);\n",
		);

		const result = checkScaffold();
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			'[FAIL] A fresh copy of the scaffold, installed on its own: its smoke:qc exited 1',
		);
		expect(result.stderr).not.toContain('where it sits');
		expect(readdirSync(temp)).toEqual([]);
	}, 120_000);

	test('says the scaffold broke where it sits, before any copy is made', () => {
		writeFixture(fixture, 'process.exit(1);\n');

		const result = checkScaffold();
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"[FAIL] The scaffold's own smoke:qc exited 1 where it sits.",
		);
		expect(result.stderr).not.toContain('A fresh copy');
		expect(readdirSync(temp)).toEqual([]);
	}, 120_000);

	test('passes a scaffold that works on its own and leaves no copy behind', () => {
		writeFixture(fixture, 'process.exit(0);\n');

		const result = checkScaffold();
		expect(result.code).toBe(0);
		expect(result.stdout).toContain('[OK] check:scaffold');
		expect(result.stdout).toContain('in a fresh copy installed on its own');
		expect(readdirSync(temp)).toEqual([]);
	}, 120_000);

	test('--parity-only names a differing package and both versions, and runs nothing', () => {
		writeFixture(fixture, 'process.exit(1);\n');
		const passed = checkScaffold('--parity-only');
		expect(passed.code).toBe(0);
		expect(passed.stderr).not.toContain('smoke:qc');

		put(fixture, 'frontend/package.json', '{"dependencies":{"react":"19.3.1"}}');
		put(fixture, 'scaffolding/frontend/package.json', '{"dependencies":{"react":"19.2.0"}}');
		const failed = checkScaffold('--parity-only');
		expect(failed.code).toBe(1);
		expect(failed.stderr).toContain(
			'react must match frontend/package.json (19.2.0 != 19.3.1)',
		);
		expect(readdirSync(temp)).toEqual([]);
	});

	test('a mistyped flag is a usage error, not a finding', () => {
		const result = Bun.spawnSync(
			[process.execPath, 'run', 'check:scaffold', '--rot', fixture],
			{
				cwd: REPO,
				stderr: 'pipe',
				windowsHide: true,
			},
		);
		expect(result.exitCode).toBe(2);
		expect(result.stderr.toString()).toContain(
			'usage: bun run check:scaffold [--parity-only] [--root <dir>]',
		);
	});
});
