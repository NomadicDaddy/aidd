import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

function renderPagination(
	page: number,
	pageSize: number,
	total: number,
	options: { hasNextPage?: boolean; isLoadingNextPage?: boolean; noun?: string } = {},
): string {
	const noun = options.noun === undefined ? '' : `noun: ${JSON.stringify(options.noun)}, `;
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { Pagination } from './src/components/shared/Pagination.tsx';",
		'const onChange = () => undefined;',
		'const onLoadNextPage = () => undefined;',
		`console.log(renderToStaticMarkup(createElement(Pagination, { hasNextPage: ${options.hasNextPage ?? false}, isLoadingNextPage: ${options.isLoadingNextPage ?? false}, ${noun}onChange, onLoadNextPage, page: ${page}, pageSize: ${pageSize}, total: ${total} })));`,
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

describe('project detail pagination control', () => {
	test('states the full item total and position for one page', () => {
		const markup = renderPagination(0, 25, 8);

		expect(markup).toContain('Showing 1–8 of 8 items');
		expect(markup).toContain('<span>Page</span>');
		expect(markup).toContain('<span>of 1</span>');
		expect(markup.match(/<option/gu)).toHaveLength(1);
		expect(markup.match(/disabled=""/gu)).toHaveLength(2);
	});

	test('offers every page as a direct destination for a long result set', () => {
		const markup = renderPagination(2, 60, 383);

		expect(markup).toContain('Showing 121–180 of 383 items');
		expect(markup).toContain('<span>of 7</span>');
		expect(markup.match(/<option/gu)).toHaveLength(7);
		expect(markup).toContain('<option value="2" selected="">3</option>');
	});

	test('keeps Next available at the loaded boundary when another cursor page exists', () => {
		const markup = renderPagination(0, 5, 5, { hasNextPage: true });

		expect(markup).toContain('Showing 1–5 of 5+ items');
		expect(markup).toContain('<span>of 1+</span>');
		expect(markup.match(/disabled=""/gu)).toHaveLength(1);
	});

	test("counts the list in its own toolbar's noun", () => {
		// Runs read 'Matching 62 of 62 runs' above and '… of 62+ items' below: one list, two nouns.
		const markup = renderPagination(0, 5, 62, { hasNextPage: true, noun: 'runs' });

		expect(markup).toContain('Showing 1–5 of 62+ runs');
		expect(markup).not.toContain('+ items');
	});

	test('disables Next while another cursor page is loading', () => {
		const markup = renderPagination(0, 5, 5, {
			hasNextPage: true,
			isLoadingNextPage: true,
		});

		expect(markup.match(/disabled=""/gu)).toHaveLength(2);
	});
});
