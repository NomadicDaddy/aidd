import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { runGuardedStep } from '../../scripts/lib/smoke-qc/guarded-step.ts';
import {
	canSkipStep,
	createSmokeCacheEvaluationContext,
	getSmokeCachePath,
} from '../../scripts/smoke-cache.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A pass was cached by hashing the step's inputs after the command finished, so an edit made
// while it ran was recorded as checked (audit QC-PIPELINE 1793577526). Each case is a disposable
// folder holding check:max-lines' declared inputs; the "command" edits them before it succeeds,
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
