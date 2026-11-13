import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { runCriticalPath } from '../../scripts/check-critical-path.ts';
import { CRITICAL_PATH_GZIP_CEILING } from '../../scripts/lib/critical-path/budget.ts';
import { runMinification } from '../../scripts/verify-minification.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// Both build-output gates read their size budget with an unchecked cast. A missing budget was a
// skip that passed, and an empty or partial one compared every size against undefined, so each
// gate reported green while holding no limit. Every case here uses its own temporary build and
// budget; the committed budgets are never touched.

const REACT_MARKER = 'react.transitional.element useState Minified React error';

/** Every budget that can't be used, as file contents, with no budget at all as `null`. */
function unusable(fields: readonly string[]): [string, null | string][] {
	const valid = Object.fromEntries(fields.map((field) => [field, 1_000_000]));
	const cases: [string, null | string][] = [
		['a missing file', null],
		['invalid JSON', '{ not json'],
		['an array', '[]'],
		['an empty object', '{}'],
	];
	for (const field of fields) {
		const { [field]: _dropped, ...rest } = valid;
		cases.push([`no ${field}`, JSON.stringify(rest)]);
		for (const bad of [0, -1, 1.5, '1000', null]) {
			cases.push([
				`${field} of ${JSON.stringify(bad)}`,
				JSON.stringify({ ...valid, [field]: bad }),
			]);
		}
	}
	return cases;
}

function quiet<T>(run: () => T): T {
	const original = console.log;
	console.log = () => {};
	try {
		return run();
	} finally {
		console.log = original;
	}
}

function writeOrSkip(path: string, contents: null | string): void {
	if (contents !== null) writeFileSync(path, contents);
}

const CRITICAL_FIELDS = ['maxCriticalPathBrotliBytes', 'maxCriticalPathGzipBytes'] as const;

/** A build that passes every other critical-path check, so the budget alone decides. */
function criticalDist(): string {
	const dir = testTempDirSync('budget-critical-');
	mkdirSync(join(dir, 'assets'), { recursive: true });
	writeFileSync(join(dir, 'assets', 'app.css'), 'body{color:red}');
	writeFileSync(join(dir, 'assets', 'entry.js'), 'import{r}from"./react.js";r()');
	writeFileSync(join(dir, 'assets', 'react.js'), `export const r=()=>"${REACT_MARKER}"`);
	writeFileSync(
		join(dir, 'index.html'),
		[
			'<script type="module" src="/assets/entry.js"></script>',
			'<link rel="modulepreload" href="/assets/react.js">',
			'<link rel="stylesheet" href="/assets/app.css">',
		].join('\n'),
	);
	return dir;
}

function critical(contents: null | string, updateBudget = false): { code: number; path: string } {
	const distDir = criticalDist();
	const budgetPath = join(distDir, 'budget.json');
	writeOrSkip(budgetPath, contents);
	const code = quiet(() => runCriticalPath({ budgetPath, distDir, updateBudget }));
	return { code, path: budgetPath };
}

describe('critical-path budget', () => {
	for (const [name, contents] of unusable(CRITICAL_FIELDS)) {
		test(`fails with ${name}`, () => {
			expect(critical(contents).code).toBe(1);
		});
	}

	test('passes within both limits and fails past either', () => {
		expect(
			critical(
				JSON.stringify({
					maxCriticalPathBrotliBytes: 1_000_000,
					maxCriticalPathGzipBytes: 1_000_000,
				}),
			).code,
		).toBe(0);
		expect(
			critical(
				JSON.stringify({
					maxCriticalPathBrotliBytes: 1,
					maxCriticalPathGzipBytes: 1_000_000,
				}),
			).code,
		).toBe(1);
		expect(
			critical(
				JSON.stringify({
					maxCriticalPathBrotliBytes: 1_000_000,
					maxCriticalPathGzipBytes: 1,
				}),
			).code,
		).toBe(1);
	});

	test('--update-budget over an unusable budget writes the fixed gzip ceiling', () => {
		for (const contents of [null, '{}', '{"maxCriticalPathGzipBytes":"999999999"}']) {
			const { code, path } = critical(contents, true);
			expect(code).toBe(0);
			const written = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, number>;
			expect(written.maxCriticalPathGzipBytes).toBe(CRITICAL_PATH_GZIP_CEILING);
		}
	});
});

const BUNDLE_FIELDS = ['maxCssBytes', 'maxJsBytes'] as const;

async function minification(contents: null | string): Promise<number> {
	const root = testTempDirSync('budget-minify-');
	mkdirSync(join(root, 'frontend', 'dist', 'assets'), { recursive: true });
	mkdirSync(join(root, 'scripts'), { recursive: true });
	writeFileSync(join(root, 'frontend', 'dist', 'assets', 'app.js'), 'const a=1;export{a};');
	writeFileSync(join(root, 'frontend', 'dist', 'assets', 'app.css'), 'body{color:red}');
	writeOrSkip(join(root, 'scripts', 'bundle-budget.json'), contents);
	const original = console.log;
	console.log = () => {};
	try {
		return await runMinification({ root });
	} finally {
		console.log = original;
	}
}

describe('bundle budget', () => {
	for (const [name, contents] of unusable(BUNDLE_FIELDS)) {
		test(`fails with ${name}`, async () => {
			expect(await minification(contents)).toBe(1);
		});
	}

	test('passes within both limits and fails past either', async () => {
		expect(
			await minification(JSON.stringify({ maxCssBytes: 1_000_000, maxJsBytes: 1_000_000 })),
		).toBe(0);
		expect(await minification(JSON.stringify({ maxCssBytes: 1, maxJsBytes: 1_000_000 }))).toBe(
			1,
		);
		expect(await minification(JSON.stringify({ maxCssBytes: 1_000_000, maxJsBytes: 1 }))).toBe(
			1,
		);
	});
});
