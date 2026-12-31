import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { acquireTestRunLock } from '../../scripts/lib/test-run-lock.ts';
import { testTempRootFor } from '../../scripts/lib/test-temp-root.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

import { testTempDirSync } from '../_helpers/temp.ts';

// The gate's `test` step replays from the runner's cache when its inputs are unchanged, and a
// replay runs nothing. The uncacheable `prepare:test-run` step before it is what still refuses a
// gate beside a live suite and still clears killed runs' fixtures on such a warm run. This drives
// the delivered runner's full lane over a fixture repository whose config has the same two steps,
// with the real prepare script, and a suite step that says when it actually ran.

const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const SUITE_RAN = 'fixture suite ran';

/** This environment without git's or the gate's own variables, which would point the fixture's
 * git at another repository or make its runner refuse as a gate started inside a gate. */
function fixtureEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		const upper = key.toUpperCase();
		if (value === undefined || upper.startsWith('GIT_') || upper.startsWith('SMOKESTACK_'))
			continue;
		env[key] = value;
	}
	return env;
}

function git(root: string, args: string[]): string {
	const run = Bun.spawnSync(['git', '-c', 'core.autocrlf=false', ...args], {
		cwd: root,
		env: fixtureEnv(),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
	return run.stdout.toString();
}

/** The runner as delivered (byte for byte, with git's modes, so its lock check passes) and a
 * two-step config: the real prepare script, then a cached suite. */
function buildFixture(root: string): void {
	git(root, ['init', '-q']);
	const staged = git(AIDD_ROOT, ['ls-files', '-s', '-z', 'scripts/smokestack']);
	const executable: string[] = [];
	for (const entry of staged.split('\0').filter(Boolean)) {
		const [meta, file] = entry.split('\t');
		if (file === undefined || file === 'scripts/smokestack/smokestack.json') continue;
		mkdirSync(dirname(join(root, file)), { recursive: true });
		copyFileSync(join(AIDD_ROOT, file), join(root, file));
		if (meta?.startsWith('100755')) executable.push(file);
	}
	const prepare = join(AIDD_ROOT, 'scripts', 'prepare-test-run.ts').replaceAll('\\', '/');
	writeFileSync(join(root, 'suite.ts'), `console.log(${JSON.stringify(SUITE_RAN)});\n`);
	writeFileSync(
		join(root, 'package.json'),
		JSON.stringify({
			name: 'aidd',
			private: true,
			scripts: { 'prepare:test-run': `bun ${prepare}`, test: 'bun suite.ts' },
		}),
	);
	writeFileSync(
		join(root, '.gitignore'),
		[
			'/.smokestack-cache.json',
			'/.smokestack-cache.json.*.tmp',
			'/.smokestack-result.json',
			'/.smokestack-result.json.*',
			'',
		].join('\n'),
	);
	writeFileSync(
		join(root, 'scripts', 'smokestack', 'smokestack.json'),
		JSON.stringify({
			qc: {
				steps: [
					{
						cache: { uncacheable: 'checks for a test run active now' },
						description: 'No other test run is active',
						name: 'prepare:test-run',
						run: ['bun', 'run', 'prepare:test-run'],
					},
					{
						cache: { inputs: ['package.json', 'suite.ts'] },
						description: 'The suite',
						name: 'test',
						run: ['bun', 'run', 'test'],
					},
				],
			},
			version: 1,
		}),
	);
	git(root, ['add', '-A']);
	for (const file of executable) git(root, ['update-index', '--chmod=+x', file]);
	git(root, [
		'-c',
		'user.name=aidd Test',
		'-c',
		'user.email=t@example.invalid',
		'commit',
		'-qm',
		'f',
	]);
}

function runFullLane(root: string): { code: null | number; output: string } {
	const run = Bun.spawnSync([process.execPath, 'scripts/smokestack/smokestack.ts'], {
		cwd: root,
		env: fixtureEnv(),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	return { code: run.exitCode, output: `${run.stdout.toString()}${run.stderr.toString()}` };
}

describe('the full gate beside a live test run, with the test step cached', () => {
	let root = '';
	let litter = '';

	beforeAll(() => {
		root = testTempDirSync('aidd-gate-guard-');
		buildFixture(root);
		litter = join(testTempRootFor(root), 'killed-run-fixture.txt');
	});

	afterAll(async () => {
		await removeTempTree(testTempRootFor(root));
	});

	test('a cold run passes and records the suite', () => {
		const run = runFullLane(root);
		expect(run.output).toContain(SUITE_RAN);
		expect(run.code).toBe(0);
	});

	test('a warm run beside a live suite fails, replays the suite, and leaves its fixtures', async () => {
		mkdirSync(dirname(litter), { recursive: true });
		writeFileSync(litter, 'a live run owns this\n');
		const lock = await acquireTestRunLock(root);
		if (lock.kind !== 'held') throw new Error(lock.reason);
		let run: { code: null | number; output: string };
		try {
			run = runFullLane(root);
		} finally {
			await lock.run.release();
		}
		expect(run.output).toContain('tests were NOT validated by this run');
		expect(run.output).not.toContain(SUITE_RAN);
		expect(run.code).toBe(1);
		expect(existsSync(litter)).toBe(true);
	});

	test('a warm run with no live suite passes and still clears killed runs fixtures', () => {
		const run = runFullLane(root);
		expect(run.output).not.toContain(SUITE_RAN);
		expect(run.code).toBe(0);
		expect(existsSync(litter)).toBe(false);
	});
});
