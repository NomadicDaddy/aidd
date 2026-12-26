import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser } from 'puppeteer';

import { parseCrawlArgs } from '../../scripts/crawltest-config.ts';
import type { CrawlReport } from '../../scripts/crawltest-types.ts';
import { NOT_FOUND_PAGE_SELECTOR } from '../../scripts/lib/crawltest/page-assertions/core.ts';
import { runCrawltest } from '../../scripts/lib/crawltest/crawl.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

const restores: (() => void)[] = [];

afterEach(() => {
	for (const restore of restores.splice(0)) restore();
});

/** Runs a crawl of one healthy route and then the missing one, and reads back what it wrote. */
async function crawlMissingRoute(notFoundRendered: boolean, root: string) {
	let opened = '';
	const page = {
		$: async (selector: string) =>
			notFoundRendered &&
			selector === NOT_FOUND_PAGE_SELECTOR &&
			opened.includes('/crawltest-missing-')
				? {}
				: null,
		close: async () => undefined,
		evaluate: async (script: unknown) =>
			typeof script === 'string' && script.includes('innerText')
				? 'A healthy page with enough text'
				: null,
		evaluateOnNewDocument: async () => undefined,
		goto: async (url: string) => {
			opened = url;
			return { status: () => 200 };
		},
		on: () => undefined,
		setViewport: async () => undefined,
	};
	const browser = { close: async () => undefined, newPage: async () => page };
	const launch = spyOn(puppeteer, 'launch').mockResolvedValue(browser as unknown as Browser);
	const cwd = spyOn(process, 'cwd').mockReturnValue(root);
	restores.push(
		() => launch.mockRestore(),
		() => cwd.mockRestore(),
	);
	const exitCode = await runCrawltest(
		parseCrawlArgs(['--404', '--base-url', 'http://127.0.0.1:1', '--page', '/projects']),
	);
	return {
		exitCode,
		report: JSON.parse(
			await readFile(join(root, 'logs/crawltest.json'), 'utf8'),
		) as CrawlReport,
		summary: await readFile(join(root, 'logs/crawltest-summary.md'), 'utf8'),
	};
}

test('a missing route without the not-found page fails the written report too', async () => {
	const root = await mkdtemp(join(tmpdir(), 'aidd-crawl-404-'));
	try {
		const { exitCode, report, summary } = await crawlMissingRoute(false, root);

		expect(exitCode).toBe(1);
		expect(report.summary).toMatchObject({ success: false, totalErrors: 1 });
		expect(report.errors[0]).toMatchObject({
			details: { route: expect.stringMatching(/^\/crawltest-missing-\d+$/) },
			type: 'PAGE_ASSERTION',
		});
		expect(summary).toContain('did not render the not-found page');
	} finally {
		await removeTempTree(root);
	}
});

test('a rendered not-found page leaves the written report passing', async () => {
	const root = await mkdtemp(join(tmpdir(), 'aidd-crawl-404-'));
	try {
		const { exitCode, report, summary } = await crawlMissingRoute(true, root);

		expect(exitCode).toBe(0);
		expect(report.summary).toMatchObject({ success: true, totalErrors: 0 });
		expect(summary).toContain('No hard failures.');
	} finally {
		await removeTempTree(root);
	}
});
