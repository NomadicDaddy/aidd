import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { catalogFilterSearchParams } from '../../frontend/src/lib/catalogFilterParams.ts';
import { isLivePath, liveSearchParams } from '../../frontend/src/lib/liveSearchParams.ts';
import {
	resetFilterParams,
	toggledSortParams,
} from '../../frontend/src/pages/projects/projectsFilterParams.ts';

const SRC = resolve(import.meta.dir, '../../frontend/src');
const original = Object.getOwnPropertyDescriptor(globalThis, 'window');

/** Stands in for the address bar, which the router updates before a write returns. */
function showUrl(href: string): void {
	const url = new URL(href, 'http://panel.invalid');
	Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: url } });
}

afterEach(() => {
	if (original) Object.defineProperty(globalThis, 'window', original);
	else Reflect.deleteProperty(globalThis, 'window');
});

describe('live search params', () => {
	test('a second write before a re-render keeps the first', () => {
		showUrl('/skills?view=grid');
		showUrl(`/skills?${catalogFilterSearchParams(liveSearchParams(), { q: 'audit' })}`);
		const second = catalogFilterSearchParams(liveSearchParams(), { category: 'review' });
		expect(second.toString()).toBe('view=grid&q=audit&category=review');
	});

	test('each copy is its own', () => {
		showUrl('/projects?q=a');
		liveSearchParams().delete('q');
		expect(liveSearchParams().get('q')).toBe('a');
	});

	test('an effect of a page the address bar has left knows it', () => {
		showUrl('/projects/my%20app?tab=code');
		expect(isLivePath('/projects/my%20app')).toBe(true);
		expect(isLivePath('/projects/my app')).toBe(true);
		expect(isLivePath('/projects')).toBe(false);
	});
});

describe('projects list sort and reset', () => {
	const sorted = (query: string, key: Parameters<typeof toggledSortParams>[1]): string =>
		toggledSortParams(new URLSearchParams(query), key).toString();

	test('a click reads the active sort from the params it changes', () => {
		// Two clicks on one column inside one render: the second flips what the first wrote.
		const first = sorted('q=x', 'tokens');
		expect(first).toBe('q=x&sort=tokens');
		const second = sorted(first, 'tokens');
		expect(second).toBe('q=x&sort=tokens&dir=desc');
		expect(sorted(second, 'tokens')).toBe('q=x&sort=tokens');
		expect(sorted(second, 'name')).toBe('q=x');
	});

	test('a reset keeps only a sort that is not the default', () => {
		const reset = (query: string): string =>
			resetFilterParams(new URLSearchParams(query)).toString();
		expect(reset('q=x&phase=mvp&sort=tokens&dir=desc')).toBe('sort=tokens&dir=desc');
		expect(reset('q=x&sort=name&dir=asc')).toBe('');
	});
});

// react-router hands an updater the last render's params, so neither they nor `searchParams` may be
// what a writer starts from. The Runs page is left out: it writes its whole query from its own state.
test('every URL writer in the panel starts from the live URL', () => {
	const writers = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
		.filter((file) => /\.tsx?$/.test(file) && !file.endsWith('useRunsPage.ts'))
		.map((file) => ({ file, source: readFileSync(join(SRC, file), 'utf8') }))
		.filter(({ source }) => /\bsetSearchParams\(/.test(source));
	expect(writers.length).toBeGreaterThanOrEqual(9);
	for (const { file, source } of writers) {
		expect(source, file).toContain('liveSearchParams()');
		expect(source, file).not.toMatch(/setSearchParams\(\s*(?:function|\(?\w*\)?\s*=>)/);
		expect(source, file).not.toMatch(/SearchParams\(\s*searchParams\b/);
	}
});
