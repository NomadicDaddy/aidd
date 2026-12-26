import { describe, expect, test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'puppeteer';

import { FRONTEND_ROUTE_IDS, FRONTEND_ROUTE_PATHS } from 'aidd-shared/contracts/frontend-routes';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { parseCrawlArgs } from '../../scripts/crawltest-config.ts';
import { TestResults } from '../../scripts/crawltest-results.ts';
import { CRAWL_ROUTE_COVERAGE, DEFAULT_ROUTES } from '../../scripts/crawltest-types.ts';
import {
	assert404,
	isProjectDetailRoute,
	NOT_FOUND_PAGE_SELECTOR,
	RENDER_ERROR_SELECTOR,
	shouldTestInteractions,
} from '../../scripts/lib/crawltest/page-assertions/core.ts';
import { initialRoutes } from '../../scripts/lib/crawltest/projects.ts';
import { visitRoute } from '../../scripts/lib/crawltest/visit.ts';

/** A page that shows this text and carries one marker, or none. */
function markedPage(marker: null | string, text: string): Page {
	return {
		$: async (selector: string) => (selector === marker ? {} : null),
		evaluate: async (script: string) => {
			if (script.includes('innerText')) return text;
			return script.includes('a[href]') ? [] : true;
		},
		goto: async () => ({ status: () => 200 }),
		screenshot: async () => undefined,
		waitForFunction: async () => undefined,
		waitForSelector: async () => undefined,
	} as unknown as Page;
}

function crawlArgs() {
	return {
		...parseCrawlArgs([]),
		baseUrl: 'http://crawltest.local',
		baseUrlProvided: true,
	};
}

const routeFetcher = async (input: RequestInfo | URL): Promise<Response> => {
	const path = new URL(input instanceof Request ? input.url : input).pathname;
	if (path === '/api/v1/projects') {
		return Response.json({ projects: [{ id: 'project/id', name: 'aidd' }] });
	}
	if (path === '/api/v1/recipes') {
		return Response.json({ recipes: [{ id: 'recipe id' }] });
	}
	if (path === '/api/v1/pipeline-sessions') {
		return Response.json({ sessions: [{ id: 'session/id' }] });
	}
	return new Response('Not found', { status: 404 });
};

const expectedDynamicMisses = [
	'[crawltest] no representative pipeline-session; detail route not crawled',
	'[crawltest] no representative project; detail route not crawled',
	'[crawltest] no representative recipe; detail route not crawled',
];

async function expectDynamicRouteMisses(fetcher: typeof routeFetcher): Promise<void> {
	const messages: string[] = [];
	const routes = await initialRoutes(crawlArgs(), fetcher, (message) => messages.push(message));

	expect(routes).toEqual(DEFAULT_ROUTES);
	expect(messages).toEqual(expectedDynamicMisses);
}

describe('crawltest route parity', () => {
	test('classifies every frontend route for crawl coverage', () => {
		expect(Object.keys(CRAWL_ROUTE_COVERAGE).sort()).toEqual([...FRONTEND_ROUTE_IDS].sort());
		expect(new Set(FRONTEND_ROUTE_IDS).size).toBe(FRONTEND_ROUTE_IDS.length);
		expect(FRONTEND_ROUTE_IDS.at(-1)).toBe('notFound');
		expect(CRAWL_ROUTE_COVERAGE.notFound).toEqual({
			kind: 'not-found',
			requiresFlag: '--404',
		});
		expect(parseCrawlArgs(['--404']).check404).toBe(true);
	});

	test('seeds every static route, including create and matrix pages', () => {
		for (const route of [
			FRONTEND_ROUTE_PATHS.about,
			FRONTEND_ROUTE_PATHS.diary,
			FRONTEND_ROUTE_PATHS.projectProfileMatrix,
			FRONTEND_ROUTE_PATHS.recipeCreate,
			FRONTEND_ROUTE_PATHS.settingsExecutionIdentityBadges,
		]) {
			expect(DEFAULT_ROUTES).toContain(route);
		}
		expect(DEFAULT_ROUTES).toContain('/docs/getting-started');
		expect(new Set(DEFAULT_ROUTES).size).toBe(DEFAULT_ROUTES.length);
	});

	test('materializes each data-backed detail route when representative records exist', async () => {
		const routes = await initialRoutes(crawlArgs(), routeFetcher);

		expect(routes).toContain('/projects/project%2Fid');
		expect(routes).toContain('/recipes/recipe%20id');
		expect(routes).toContain('/pipeline-sessions/session%2Fid');
	});

	test('targeted crawls do not require route-discovery APIs', async () => {
		const failFetcher = async (): Promise<Response> => {
			throw new Error('route discovery should not run');
		};
		const routes = await initialRoutes(
			{ ...crawlArgs(), page: FRONTEND_ROUTE_PATHS.director },
			failFetcher,
		);

		expect(routes).toEqual([FRONTEND_ROUTE_PATHS.director]);
	});

	test('reports empty dynamic catalogs without failing static coverage', async () => {
		await expectDynamicRouteMisses(async (input) => {
			const path = new URL(input instanceof Request ? input.url : input).pathname;
			if (path === '/api/v1/projects') return Response.json({ projects: [] });
			if (path === '/api/v1/recipes') return Response.json({ recipes: [] });
			if (path === '/api/v1/pipeline-sessions') return Response.json({ sessions: [] });
			return new Response('Not found', { status: 404 });
		});
	});

	test('reports unavailable dynamic route-discovery APIs', async () => {
		await expectDynamicRouteMisses(async () => {
			throw new Error('API unavailable');
		});
	});
});

describe('crawltest page classification', () => {
	test.each([
		['a healthy page that quotes an error, a 404 included', null, []],
		['the not-found page', NOT_FOUND_PAGE_SELECTOR, ['/runs rendered a 404 page']],
		['the render-error fallback', RENDER_ERROR_SELECTOR, ['/runs rendered an error page']],
	])('judges %s by its marker, not by its words', async (_name, marker, expected) => {
		const screenshots = await mkdtemp(join(tmpdir(), 'aidd-crawl-shots-'));
		const results = new TestResults();
		const { errors } = await visitRoute(
			markedPage(marker, 'Something went wrong: uncaught runtime error after HTTP 404'),
			'http://crawltest.local',
			'/runs',
			screenshots,
			false,
			'desktop',
			false,
			results,
			{
				baseUrl: 'http://crawltest.local',
				contentMinLength: 10,
				interactionDelay: 0,
				pageSettleDelay: 0,
				screenshotDirectory: screenshots,
				timeout: 1000,
			},
		);

		await removeTempTree(screenshots);
		expect(errors).toEqual(expected);
		expect(results.generateReport().summary.success).toBe(expected.length === 0);
	});

	test('does not take the profile matrix for a project, but still tries its controls', () => {
		expect(isProjectDetailRoute('/projects/abc?tab=features')).toBe(true);
		expect(isProjectDetailRoute(FRONTEND_ROUTE_PATHS.projectProfileMatrix)).toBe(false);
		expect(shouldTestInteractions(FRONTEND_ROUTE_PATHS.projectProfileMatrix)).toBe(true);
	});

	test('asserts the not-found marker when --404 coverage runs', async () => {
		const visited: string[] = [];
		const queried: string[] = [];
		const page = {
			// Asserting the selector reaches page.$ verbatim is the point: it proves the marker
			// crosses as an argument rather than being spliced into an evaluated source string.
			$: async (selector: string) => {
				queried.push(selector);
				return {};
			},
			goto: async (url: string) => {
				visited.push(url);
			},
		} as unknown as Page;

		expect(await assert404(page, crawlArgs().baseUrl, '/crawltest-missing-1')).toEqual([]);
		expect(queried).toEqual([NOT_FOUND_PAGE_SELECTOR]);
		expect(new URL(visited[0]!).pathname).toBe('/crawltest-missing-1');
	});

	test('reports a failure when the not-found marker is absent', async () => {
		const page = {
			$: async () => null,
			goto: async () => undefined,
		} as unknown as Page;

		expect(await assert404(page, crawlArgs().baseUrl, '/crawltest-missing-1')).toEqual([
			expect.stringContaining('did not render the not-found page'),
		]);
	});
});
