import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	describeStepFailure,
	gateFreshCopy,
	STEP_TIMEOUT_MS,
} from '../../scripts/lib/scaffold-fresh-copy.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

/**
 * A scaffold with no dependencies, so `bun install` needs no registry. Its smoke:qc runs check.ts,
 * which the caller writes.
 */
function writeScaffold(dir: string, check: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({
			private: true,
			scripts: { 'smoke:qc': 'bun check.ts' },
			version: '0.1.0',
		}),
	);
	writeFileSync(join(dir, 'check.ts'), check);
}

describe('gateFreshCopy', () => {
	let root: string;
	let tempParent: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'aidd-scaffold-fresh-test-'));
		tempParent = join(root, 'temp');
		mkdirSync(tempParent);
	});

	afterEach(async () => {
		await removeTempTree(root);
	});

	test('a scaffold that only works where it sits passes in place and fails once copied', async () => {
		// Stands for a type or package that resolves only through aidd's tree, beside the scaffold.
		writeFileSync(join(root, 'outside.ts'), 'export const reached = true;\n');
		const scaffold = join(root, 'scaffold');
		writeScaffold(
			scaffold,
			"import { reached } from '../outside.ts';\nif (!reached) process.exit(1);\n",
		);

		const inPlace = Bun.spawnSync([process.execPath, 'run', 'smoke:qc'], { cwd: scaffold });
		expect(inPlace.exitCode).toBe(0);

		const result = await gateFreshCopy(scaffold, tempParent);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toStartWith('its smoke:qc exited 1');
		expect(readdirSync(tempParent)).toEqual([]);
	}, 60_000);

	test('a scaffold that works on its own passes and leaves no folder behind', async () => {
		const scaffold = join(root, 'scaffold');
		writeScaffold(scaffold, 'process.exit(0);\n');

		expect(await gateFreshCopy(scaffold, tempParent)).toEqual({ ok: true });
		expect(readdirSync(tempParent)).toEqual([]);
	}, 60_000);

	test("the copy takes neither the scaffold's node_modules nor its bun.lock", async () => {
		const scaffold = join(root, 'scaffold');
		writeScaffold(
			scaffold,
			[
				"import { existsSync, readFileSync } from 'node:fs';",
				"if (existsSync('node_modules/left-behind')) process.exit(2);",
				"if (existsSync('bun.lock') && readFileSync('bun.lock', 'utf8').includes('left-behind')) process.exit(3);",
				'',
			].join('\n'),
		);
		mkdirSync(join(scaffold, 'node_modules', 'left-behind'), { recursive: true });
		writeFileSync(
			join(scaffold, 'bun.lock'),
			'{ "lockfileVersion": 1, "left-behind": true }\n',
		);

		expect(await gateFreshCopy(scaffold, tempParent)).toEqual({ ok: true });
		expect(readdirSync(tempParent)).toEqual([]);
	}, 60_000);
});

describe('describeStepFailure', () => {
	test('an unreachable registry is named, with bun’s own words', () => {
		const stderr =
			'bun install v1.4.5\nerror: ConnectionRefused downloading package manifest react\n';
		expect(describeStepFailure('bun install', { code: 1, stderr, timedOut: false })).toBe(
			'bun install could not reach the package registry (exit 1): error: ConnectionRefused downloading package manifest react',
		);
	});

	test('a timeout is named, with the last thing bun said', () => {
		const outcome = { code: 1, stderr: 'Resolving dependencies\n', timedOut: true };
		expect(describeStepFailure('bun install', outcome)).toBe(
			`bun install timed out after ${STEP_TIMEOUT_MS / 1000} s: Resolving dependencies`,
		);
	});

	test('any other failure gives the exit code and bun’s last line', () => {
		const stderr = 'error: No version matching "9.9.9" found for "react"\n';
		expect(describeStepFailure('bun install', { code: 1, stderr, timedOut: false })).toBe(
			'bun install exited 1: error: No version matching "9.9.9" found for "react"',
		);
		expect(describeStepFailure('its smoke:qc', { code: 2, stderr: '', timedOut: false })).toBe(
			'its smoke:qc exited 2',
		);
	});

	test('connection words in a smoke:qc failure are not read as the registry', () => {
		const stderr = 'error TS2304: Cannot find name ConnectionRefused\n';
		expect(describeStepFailure('its smoke:qc', { code: 1, stderr, timedOut: false })).toBe(
			'its smoke:qc exited 1: error TS2304: Cannot find name ConnectionRefused',
		);
	});
});
