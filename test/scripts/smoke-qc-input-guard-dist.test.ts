import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { runGuardedStep } from '../../scripts/lib/smoke-qc/guarded-step.ts';
import { getSmokeCachePath, snapshotStepInputs } from '../../scripts/smoke-cache.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// build:analyze declares frontend/dist as an input (its check reads those bytes) and rebuilds dist
// itself, and every build writes a fresh timestamp into dist/release-build.json and into the
// aidd-build-timestamp meta of dist/index.html. The inputs-changed guard compared dist before and
// after, so the step failed every full gate (b452b7f3, QC_EXIT=1; Morticia #55873 found the
// index.html half). Each case below is the step's command rewriting what a real build rewrites.

const STEP = 'build:analyze';
const LITERALS = [
	'bun.lock',
	'frontend/buildRevision.ts',
	'frontend/index.html',
	'frontend/package.json',
	'frontend/releaseBuildPlugin.ts',
	'frontend/tsconfig.json',
	'frontend/vite.config.ts',
	'package.json',
	'scripts/check-bundle-analysis.ts',
	'scripts/lib/bundle-artifact-hash.ts',
	'scripts/lib/release-build.ts',
	'shared/package.json',
	'shared/tsconfig.json',
];

function indexHtml(stamp: string): string {
	return `<html><head><meta content="${stamp}" name="aidd-build-timestamp"></head></html>\n`;
}

function releaseBuild(stamp: string): string {
	return `${JSON.stringify({ assets: [], timestamp: stamp, version: '3.9.7' })}\n`;
}

function write(root: string, file: string, contents: string): void {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), contents);
}

async function withBuild(run: (root: string) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-qc-dist-guard-');
	try {
		for (const file of LITERALS) write(root, file, '\n');
		write(root, 'frontend/src/main.tsx', 'export const app = 1;\n');
		write(root, 'shared/src/a.ts', 'export const a = 1;\n');
		write(root, 'frontend/dist/index.html', indexHtml('2026-11-17T12:00:00.000Z'));
		write(root, 'frontend/dist/release-build.json', releaseBuild('2026-11-17T12:00:00.000Z'));
		write(root, 'frontend/dist/assets/index-abc.js', 'console.log(1);\n');
		await run(root);
	} finally {
		await removeTempTree(root);
	}
}

function cachedHash(root: string): string | undefined {
	const cache = JSON.parse(readFileSync(getSmokeCachePath(root), 'utf8')) as {
		steps: Record<string, { dependencyHash: string } | undefined>;
	};
	return cache.steps[STEP]?.dependencyHash;
}

describe('build:analyze is not failed by the dist it writes itself', () => {
	const rewrites: [string, (root: string) => void][] = [
		[
			"release-build.json's timestamp",
			(root) =>
				write(
					root,
					'frontend/dist/release-build.json',
					releaseBuild('2026-11-17T13:11:37.480Z'),
				),
		],
		[
			"index.html's aidd-build-timestamp meta",
			(root) =>
				write(root, 'frontend/dist/index.html', indexHtml('2026-11-17T13:11:37.480Z')),
		],
	];
	for (const [name, rewrite] of rewrites) {
		test(`passes and caches when the build rewrites ${name}`, async () => {
			await withBuild(async (root) => {
				const result = await runGuardedStep(root, STEP, async () => {
					rewrite(root);
					return 0;
				});
				expect(result.outcome).toBe('pass');
				expect(cachedHash(root)).toBeDefined();
			});
		});
	}

	test('still fails, caching nothing, when a source it builds from changes while it runs', async () => {
		await withBuild(async (root) => {
			const result = await runGuardedStep(root, STEP, async () => {
				write(root, 'frontend/dist/index.html', indexHtml('2026-11-17T13:11:37.480Z'));
				write(root, 'frontend/src/main.tsx', 'export const app = 2;\n');
				return 0;
			});
			expect(result.outcome).toBe('changed');
		});
	});

	test('keys its pass on dist as the build left it, so a later dist change misses', async () => {
		await withBuild(async (root) => {
			await runGuardedStep(root, STEP, async () => {
				write(root, 'frontend/dist/index.html', indexHtml('2026-11-17T13:11:37.480Z'));
				return 0;
			});
			expect(cachedHash(root)).toBe((await snapshotStepInputs(root, STEP)) ?? undefined);
			write(root, 'frontend/dist/assets/index-abc.js', 'console.log(2);\n');
			expect(await snapshotStepInputs(root, STEP)).not.toBe(cachedHash(root));
		});
	});
});
