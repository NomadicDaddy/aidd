import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { runGuardedStep } from '../../scripts/lib/smoke-qc/guarded-step.ts';
import {
	canSkipStep,
	createSmokeCacheEvaluationContext,
	getSmokeCachePath,
	snapshotStepInputs,
} from '../../scripts/smoke-cache.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A pass was cached by hashing the step's inputs after the command finished, so an edit made
// while it ran was recorded as checked (control-panel-cutover-qc final-block clause 2). Each
// case is a disposable folder holding check:max-lines' declared inputs; the "command" edits
// them before it succeeds,
// the way a concurrent editor would.

const STEP = 'check:max-lines';

async function withInputs(run: (root: string) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-qc-input-guard-');
	try {
		writeFileSync(join(root, 'package.json'), '{"name":"fixture"}\n');
		mkdirSync(join(root, 'scripts'), { recursive: true });
		writeFileSync(join(root, 'scripts', 'check-max-lines.ts'), 'export {};\n');
		mkdirSync(join(root, 'cli', 'src'), { recursive: true });
		writeFileSync(join(root, 'cli', 'src', 'a.ts'), 'export const a = 1;\n');
		await run(root);
	} finally {
		await removeTempTree(root);
	}
}

function cachedStep(root: string): unknown {
	const path = getSmokeCachePath(root);
	if (!existsSync(path)) return undefined;
	return (JSON.parse(readFileSync(path, 'utf8')) as { steps: Record<string, unknown> }).steps[
		STEP
	];
}

describe('a QC step is cached only for the inputs it checked', () => {
	const edits: [string, (root: string) => void][] = [
		[
			'a declared input changed',
			(root) => writeFileSync(join(root, 'cli', 'src', 'a.ts'), 'x\n'),
		],
		[
			'an input added',
			(root) => writeFileSync(join(root, 'cli', 'src', 'b.ts'), 'export {};\n'),
		],
		['an input deleted', (root) => rmSync(join(root, 'cli', 'src', 'a.ts'))],
	];
	for (const [name, edit] of edits) {
		test(`fails and caches nothing when ${name} while it ran`, async () => {
			await withInputs(async (root) => {
				const result = await runGuardedStep(root, STEP, async () => {
					edit(root);
					return 0;
				});
				expect(result.outcome).toBe('changed');
				expect(cachedStep(root)).toBeUndefined();
			});
		});
	}

	test('caches a pass whose inputs held still, and the next run reuses it', async () => {
		await withInputs(async (root) => {
			const result = await runGuardedStep(root, STEP, async () => 0);
			expect(result.outcome).toBe('pass');
			expect(cachedStep(root)).toBeDefined();
			const context = createSmokeCacheEvaluationContext();
			expect(await canSkipStep(root, STEP, false, context)).toBe(true);
		});
	});

	test('a failing command is recorded as a failure, not a pass', async () => {
		await withInputs(async (root) => {
			const result = await runGuardedStep(root, STEP, async () => 3);
			expect(result).toMatchObject({ exitCode: 3, outcome: 'fail' });
			const context = createSmokeCacheEvaluationContext();
			expect(await canSkipStep(root, STEP, false, context)).toBe(false);
		});
	});
});

// The test step's inputs are every file git lists in the worktree plus its declared tooling, so a
// source edit during the run shows in the snapshot; its published key also carries the coverage
// read after the run, and must be the key taken before the comparison (Morticia, d12ab536). The
// fixture is a git worktree ignoring what aidd's own .gitignore ignores, as the real step sees it.
const TEST_STEP_LITERALS = [
	'bun.lock',
	'bunfig.toml',
	'package.json',
	'scripts/lib/test-run-lock.ts',
	'scripts/lib/test-temp-root.ts',
	'scripts/run-test-coverage.ts',
	'scripts/run-tests.ts',
	'scripts/smoke-cache.ts',
	'scripts/smoke-qc.ts',
];

async function withTestStep(run: (root: string) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-qc-test-step-');
	try {
		for (const file of TEST_STEP_LITERALS) {
			mkdirSync(dirname(join(root, file)), { recursive: true });
			writeFileSync(join(root, file), '\n');
		}
		mkdirSync(join(root, 'backend', 'src'), { recursive: true });
		writeFileSync(join(root, 'backend', 'src', 'x.ts'), 'export const x = 1;\n');
		writeFileSync(join(root, '.gitignore'), '.tmp*/\nscripts/smoke-cache.json\n');
		if (Bun.spawnSync(['git', 'init', '-q'], { cwd: root, windowsHide: true }).exitCode !== 0) {
			throw new Error('git init failed');
		}
		await run(root);
	} finally {
		await removeTempTree(root);
	}
}

function writeCoverage(root: string): void {
	mkdirSync(join(root, '.tmp-smoke-qc-coverage'), { recursive: true });
	writeFileSync(
		join(root, '.tmp-smoke-qc-coverage', 'lcov.info'),
		'SF:backend/src/x.ts\nend_of_record\n',
	);
}

describe('the test step is cached only for the source its coverage ran against', () => {
	test('a covered source file edited during the run is not cached', async () => {
		await withTestStep(async (root) => {
			const result = await runGuardedStep(root, 'test', async () => {
				writeCoverage(root);
				writeFileSync(join(root, 'backend', 'src', 'x.ts'), 'export const x = 2;\n');
				return 0;
			});
			expect(result.outcome).toBe('changed');
			expect(existsSync(getSmokeCachePath(root))).toBe(false);
		});
	});

	test('untouched covered source is cached with its coverage under the compared key', async () => {
		await withTestStep(async (root) => {
			const result = await runGuardedStep(root, 'test', async () => {
				writeCoverage(root);
				return 0;
			});
			expect(result.outcome).toBe('pass');
			const cache = JSON.parse(readFileSync(getSmokeCachePath(root), 'utf8')) as {
				steps: Record<string, { coveredFiles?: string[]; dependencyHash: string }>;
			};
			expect(cache.steps.test?.coveredFiles).toEqual(['backend/src/x.ts']);
			const compared = await snapshotStepInputs(root, 'test', ['backend/src/x.ts']);
			expect(compared).not.toBeNull();
			expect(cache.steps.test?.dependencyHash ?? null).toBe(compared);
		});
	});
});

// A real `smoke:qc --fast` run, as a child process in a fixture: the check:max-lines command
// edits a declared input before it exits 0, the way a concurrent editor would (clause 4; Roger
// #45841, Morticia #45844). Every other fast step passes untouched.
const SMOKE_QC = join(import.meta.dir, '..', '..', 'scripts', 'smoke-qc.ts');
const FAST_STEP_LITERALS = [
	'.prettierignore',
	'.prettierrc',
	'backend/package.json',
	'backend/tsconfig.json',
	'bun.lock',
	'cli/package.json',
	'cli/tsconfig.json',
	'eslint.config.js',
	'frontend/eslint.config.js',
	'frontend/package.json',
	'frontend/tsconfig.json',
	'frontend/vite.config.ts',
	'scripts/check-max-lines.ts',
	'scripts/run-format.ts',
	'shared/package.json',
	'shared/tsconfig.json',
	'tsconfig.json',
];

describe('a real smoke:qc run whose step edits its own input', () => {
	test('exits nonzero, says the inputs changed, and caches no pass for that step', async () => {
		const root = await testTempDir('aidd-qc-run-');
		try {
			for (const file of FAST_STEP_LITERALS) {
				mkdirSync(dirname(join(root, file)), { recursive: true });
				writeFileSync(join(root, file), '\n');
			}
			mkdirSync(join(root, 'cli', 'src'), { recursive: true });
			writeFileSync(join(root, 'cli', 'src', 'a.ts'), 'export const a = 1;\n');
			writeFileSync(
				join(root, 'edit-during-check.ts'),
				[
					"import { readFileSync, writeFileSync } from 'node:fs';",
					// The check validates the input it was given, then an edit lands before it exits.
					"if (!readFileSync('cli/src/a.ts', 'utf8').includes('a = 1')) process.exit(2);",
					"writeFileSync('cli/src/a.ts', 'export const a = 2;');",
					'',
				].join('\n'),
			);
			const ok = `${JSON.stringify(process.execPath)} -e 0`;
			writeFileSync(
				join(root, 'package.json'),
				JSON.stringify({
					name: 'fixture',
					scripts: {
						'check:max-lines': `${JSON.stringify(process.execPath)} edit-during-check.ts`,
						'format:check': ok,
						'lint:fast': ok,
						typecheck: ok,
					},
				}),
			);
			const qc = Bun.spawn([process.execPath, SMOKE_QC, '--fast'], {
				cwd: root,
				stderr: 'pipe',
				stdout: 'pipe',
			});
			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(qc.stdout).text(),
				new Response(qc.stderr).text(),
				qc.exited,
			]);
			expect(exitCode).toBe(1);
			expect(`${stdout}${stderr}`).toContain(
				'[FAIL] check:max-lines - its inputs changed while it ran',
			);
			const cache = JSON.parse(readFileSync(getSmokeCachePath(root), 'utf8')) as {
				steps: Record<string, unknown>;
			};
			expect(cache.steps['check:max-lines']).toBeUndefined();
			expect(cache.steps.typecheck).toBeDefined();
		} finally {
			await removeTempTree(root);
		}
	});
});
