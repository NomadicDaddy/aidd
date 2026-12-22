import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	describeFrontendStaleness,
	evaluateFrontendStaleness,
	FRONTEND_BUILD_INPUTS,
} from '../../backend/src/frontendStaleness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

import { stepInputs } from '../_helpers/gate-config.ts';
import { testTempDirSync } from '../_helpers/temp.ts';
const tmpRoots: string[] = [];

function makeRoot(): string {
	const root = testTempDirSync('aidd-staleness-');
	tmpRoots.push(root);
	return root;
}

/** Stamp a file's mtime to a fixed epoch-second value so comparisons are deterministic. */
async function writeAt(path: string, contents: string, epochSeconds: number): Promise<void> {
	await writeFile(path, contents, 'utf8');
	await utimes(path, epochSeconds, epochSeconds);
}

/** A checkout whose frontend/src/main.tsx is dated 500 and whose dist index.html is `builtAt`. */
async function builtRoot(builtAt: number): Promise<string> {
	const root = makeRoot();
	await mkdir(join(root, 'frontend', 'src'), { recursive: true });
	await mkdir(join(root, 'frontend', 'dist'), { recursive: true });
	await writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 1;', 500);
	await writeAt(join(root, 'frontend', 'dist', 'index.html'), '<html></html>', builtAt);
	return root;
}

afterEach(async () => {
	for (const root of tmpRoots.splice(0)) {
		await removeTempTree(root);
	}
});

describe('evaluateFrontendStaleness', () => {
	test('reports production when frontend/src is absent (prebuilt dist only)', async () => {
		const root = makeRoot();
		const dist = join(root, 'frontend', 'dist');
		await mkdir(dist, { recursive: true });
		await writeAt(join(dist, 'index.html'), '<html></html>', 1_000);

		const result = await evaluateFrontendStaleness(root);
		expect(result.status).toBe('production');
	});

	test('reports missing when src exists but dist/index.html is absent', async () => {
		const root = makeRoot();
		const src = join(root, 'frontend', 'src');
		await mkdir(src, { recursive: true });
		await writeAt(join(src, 'main.tsx'), 'export const x = 1;', 1_000);

		const result = await evaluateFrontendStaleness(root);
		expect(result.status).toBe('missing');
	});

	test('reports stale, naming every newer input newest first, and not the older ones', async () => {
		const root = await builtRoot(1_000);
		await writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 2;', 2_000);
		await writeAt(join(root, 'frontend', 'index.html'), '<html></html>', 3_000);
		await writeAt(join(root, 'frontend', 'src', 'old.ts'), 'export {};', 900);

		const result = await evaluateFrontendStaleness(root);
		expect(result).toMatchObject({
			newerInputs: ['frontend/index.html', 'frontend/src/main.tsx'],
			status: 'stale',
		});
		if (result.status === 'stale') {
			expect(result.newestInputAt.getTime()).toBe(3_000_000);
			expect(describeFrontendStaleness(result)).toContain(
				'frontend/index.html, frontend/src/main.tsx',
			);
		}
	});

	test('a change under shared/src alone makes the dist stale', async () => {
		const root = await builtRoot(1_000);
		await mkdir(join(root, 'shared', 'src'), { recursive: true });
		await writeAt(join(root, 'shared', 'src', 'contract.ts'), 'export {};', 2_000);

		const result = await evaluateFrontendStaleness(root);
		expect(result).toMatchObject({ newerInputs: ['shared/src/contract.ts'], status: 'stale' });
	});

	test('a fresh dist holding an old copied public file reads fresh', async () => {
		// The build copies frontend/public with each file's own time, so the oldest file in a
		// fresh dist is far older than any source. Only index.html dates the build.
		const root = await builtRoot(2_000);
		await mkdir(join(root, 'frontend', 'public'), { recursive: true });
		await writeAt(join(root, 'frontend', 'public', 'favicon.ico'), 'icon', 10);
		await writeAt(join(root, 'frontend', 'dist', 'favicon.ico'), 'icon', 10);

		expect((await evaluateFrontendStaleness(root)).status).toBe('fresh');
	});

	test('an input dated exactly when index.html was written counts as fresh', async () => {
		const root = await builtRoot(1_500);
		await writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 3;', 1_500);

		expect((await evaluateFrontendStaleness(root)).status).toBe('fresh');
	});

	test('evaluates another dist folder when one is named', async () => {
		const root = await builtRoot(1_000);
		const next = join(root, 'frontend', 'dist.next');
		await mkdir(next, { recursive: true });
		await writeAt(join(next, 'index.html'), '<html></html>', 3_000);
		await writeAt(join(root, 'frontend', 'src', 'main.tsx'), 'export const x = 4;', 2_000);

		expect((await evaluateFrontendStaleness(root)).status).toBe('stale');
		expect((await evaluateFrontendStaleness(root, next)).status).toBe('fresh');
	});
});

describe('FRONTEND_BUILD_INPUTS', () => {
	test("is exactly the gate's build:frontend inputs, frontend/public included", () => {
		// Equal, not a subset: an input either list lacks is a build change the other misses, as
		// frontend/public once was for the gate's cache (Morticia #112254).
		const inputs: readonly string[] = FRONTEND_BUILD_INPUTS;
		expect([...inputs].sort()).toEqual([...stepInputs('build:frontend')].sort());
		expect(inputs).toContain('frontend/public/**/*');
	});
});
