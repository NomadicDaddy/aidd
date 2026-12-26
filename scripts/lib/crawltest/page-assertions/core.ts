import type { Page } from 'puppeteer';

import {
	FRONTEND_ROUTE_PATHS,
	NOT_FOUND_PAGE_MARKER,
	RENDER_ERROR_MARKER,
} from 'aidd-shared/contracts/frontend-routes';

import { DEFAULT_BASE_URL } from '../../../crawltest-types.ts';

export function pageTextScript(): string {
	return `(() => document.body ? document.body.innerText : '')()`;
}

export const NOT_FOUND_PAGE_SELECTOR = `[data-aidd-page="${NOT_FOUND_PAGE_MARKER}"]`;
export const RENDER_ERROR_SELECTOR = `[data-aidd-page="${RENDER_ERROR_MARKER}"]`;

/**
 * Asks Puppeteer to run the selector, rather than building a snippet of JavaScript around it.
 *
 * The previous form interpolated the selector into an evaluated source string and leaned on
 * JSON.stringify to make that safe. JSON.stringify escapes for *data*, not for code — it leaves
 * U+2028/U+2029 and `</script` untouched — so it is not a code sanitizer, which is what CodeQL's
 * js/bad-code-sanitization flags. `page.$` passes the selector across the CDP boundary as an
 * argument, so nothing here is ever parsed as source and the sink is gone rather than suppressed.
 */
export async function isNotFoundPage(page: Page): Promise<boolean> {
	return (await page.$(NOT_FOUND_PAGE_SELECTOR)) !== null;
}

/**
 * Whether the app's own render-error fallback is on the page. The marker decides, not the words: a
 * run transcript that quotes "Something went wrong" is a healthy page.
 * @param page The page to look at.
 * @returns True when either fallback of the error boundary is rendered.
 */
export async function isRenderErrorPage(page: Page): Promise<boolean> {
	return (await page.$(RENDER_ERROR_SELECTOR)) !== null;
}

export function isIgnorableConsoleError(text: string): boolean {
	return (
		text.includes('Cross-Origin-Opener-Policy header has been ignored') &&
		text.includes("URL's origin was untrustworthy")
	);
}

// A request the page itself cancelled reaches `requestfailed` without a server ever refusing it:
// a query aborted on unmount, a poll superseded by navigation, an extension blocking a fetch.
// Counting those as network errors made the release capture flake — /runs refetches every second,
// so navigating away from it while a poll was in flight failed the whole crawl with nothing wrong.
const CLIENT_CANCELLED_FAILURES = new Set(['net::ERR_ABORTED', 'net::ERR_BLOCKED_BY_CLIENT']);

export function isIgnorableRequestFailure(errorText: string): boolean {
	return CLIENT_CANCELLED_FAILURES.has(errorText);
}

export function isProjectDetailRoute(route: string): boolean {
	try {
		const pathname = new URL(route, DEFAULT_BASE_URL).pathname;
		// The profile matrix has the same shape but is a page of its own, not a project.
		return (
			/^\/projects\/[^/]+$/.test(pathname) &&
			pathname !== FRONTEND_ROUTE_PATHS.projectProfileMatrix
		);
	} catch {
		return false;
	}
}

export async function assert404(page: Page, baseUrl: string, route: string): Promise<string[]> {
	await page.goto(new URL(route, baseUrl).toString(), { waitUntil: 'networkidle2' });
	if (!(await isNotFoundPage(page))) {
		return [`${route} did not render the not-found page`];
	}
	return [];
}

export async function clickButtonByText(page: Page, text: string): Promise<boolean> {
	// The needle crosses as a serialised argument rather than being spliced into the source,
	// so nothing here constructs code. Matching stays an exact comparison against the trimmed
	// text, and the click stays an in-page DOM click: a Puppeteer handle click would additionally
	// require the button to be visible and in the viewport, which is a different assertion.
	return page.evaluate((buttonText) => {
		const buttons = Array.from(document.querySelectorAll('button'));
		const button = buttons.find((item) => item.textContent?.trim() === buttonText);
		if (!button) return false;
		button.click();
		return true;
	}, text);
}

export function shouldTestInteractions(route: string): boolean {
	try {
		const pathname = new URL(route, DEFAULT_BASE_URL).pathname;
		return (
			pathname === '/runs' ||
			pathname === '/director' ||
			pathname === '/audits' ||
			pathname === '/recipes' ||
			pathname === FRONTEND_ROUTE_PATHS.projectProfileMatrix ||
			isProjectDetailRoute(pathname)
		);
	} catch {
		return false;
	}
}
