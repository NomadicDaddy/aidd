import type { ElementHandle, Page } from 'puppeteer';

import type { TestResults } from './crawltest-results.ts';
import type { CrawlerOptions, InteractionScope, InteractiveElement } from './crawltest-types.ts';

import { SKIP_PATTERNS, waitForContent } from './crawltest-types.ts';

/** How many controls of one scope are activated on a page. */
const MAX_ACTIVATIONS_PER_SCOPE = 6;

/** In-page source: the controls of one scope. `main` is the page; the rest is the shared shell. */
const SCOPED_QUERY = `((selector, scope) =>
	Array.from(document.querySelectorAll(selector)).filter(
		(item) => (item.closest('main') !== null) === (scope === 'page'),
	))`;

function elementDiscoveryScript(scope: InteractionScope): string {
	return `(() => {
		const query = (selector) => ${SCOPED_QUERY}(selector, ${JSON.stringify(scope)});
		const scope = ${JSON.stringify(scope)};
		const elements = [];
		let switchIndex = 0;
		for (const element of query('button[role="switch"]:not([disabled])')) {
			elements.push({
				ariaLabel: element.getAttribute('aria-label') || undefined,
				elementId: element.getAttribute('id') || undefined,
				index: switchIndex++,
				scope,
				text: (element.textContent || '').trim().slice(0, 50),
				type: 'switch',
			});
		}

		let selectIndex = 0;
		for (const element of query('button[role="combobox"]:not([disabled]), select:not([disabled])')) {
			elements.push({
				ariaLabel: element.getAttribute('aria-label') || undefined,
				elementId: element.getAttribute('id') || undefined,
				index: selectIndex++,
				scope,
				text: (element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 50),
				type: 'select',
			});
		}

		let buttonIndex = 0;
		for (const element of query('button:not([disabled]), [role="tab"]:not([disabled])')) {
			const role = element.getAttribute('role');
			const ariaChecked = element.getAttribute('aria-checked');
			if (role === 'switch' || role === 'combobox') continue;
			if (ariaChecked !== null) continue;

			const text = (element.textContent || '').trim();
			const ariaLabel = element.getAttribute('aria-label') || undefined;
			if (!text && !ariaLabel) continue;

			elements.push({
				ariaLabel,
				elementId: element.getAttribute('id') || undefined,
				index: buttonIndex++,
				scope,
				text: text.slice(0, 50),
				type: 'button',
			});
		}

		return elements;
	})()`;
}

export async function getInteractiveElements(
	page: Page,
	scopes: readonly InteractionScope[],
): Promise<InteractiveElement[]> {
	const elements: InteractiveElement[] = [];
	for (const scope of scopes) {
		const result = await page.evaluate(elementDiscoveryScript(scope));
		if (Array.isArray(result)) elements.push(...(result as InteractiveElement[]));
	}
	return elements;
}

function labelFor(element: InteractiveElement): string {
	return element.text || element.ariaLabel || `${element.type}[${element.index}]`;
}

// Both names count: a button can read "Restart" and be labeled "Restart app".
function shouldSkip(element: InteractiveElement): boolean {
	return [labelFor(element), element.ariaLabel ?? ''].some((label) =>
		SKIP_PATTERNS.some((pattern) => pattern.test(label)),
	);
}

async function clickButton(page: Page, element: InteractiveElement): Promise<boolean> {
	const handle = await page.evaluateHandle(
		`(() => {
				const text = ${JSON.stringify(element.text)};
				const ariaLabel = ${JSON.stringify(element.ariaLabel ?? '')};
				const candidates = ${SCOPED_QUERY}('button:not([disabled]), [role="tab"]:not([disabled])', ${JSON.stringify(element.scope)})
					.filter((item) => {
						const role = item.getAttribute('role');
						return role !== 'switch' && role !== 'combobox' && item.getAttribute('aria-checked') === null;
					});
				const visible = (item) => item.getClientRects().length > 0;
				// By label only: whatever took a vanished control's place may be one the crawl skips.
				return candidates.find((item) =>
					visible(item) && (
						(text && (item.textContent || '').trim().slice(0, 50) === text) ||
						(ariaLabel && item.getAttribute('aria-label') === ariaLabel)
					)
				) ?? null;
			})()`,
	);
	const target = handle.asElement() as ElementHandle<Element> | null;
	if (!target) {
		await handle.dispose();
		return false;
	}

	try {
		await target.click();
		return true;
	} finally {
		await target.dispose();
	}
}

async function testButton(
	page: Page,
	results: TestResults,
	options: CrawlerOptions,
	element: InteractiveElement,
	pageUrl: string,
): Promise<boolean> {
	const label = labelFor(element);
	const dialogsBefore = Number(
		await page.evaluate(
			`document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"]').length`,
		),
	);

	const clicked = await clickButton(page, element);
	if (!clicked) return false;

	await Bun.sleep(500);
	const dialogsAfter = Number(
		await page.evaluate(
			`document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"]').length`,
		),
	);

	if (dialogsAfter > dialogsBefore) {
		results.dialogsTested++;
		results.addClickedElement(`button "${label}"`, pageUrl, true, 'dialog-trigger');
		await page.keyboard.press('Escape');
		await Bun.sleep(300);
	} else {
		results.addClickedElement(`button "${label}"`, pageUrl, true, 'click');
	}

	if (page.url() !== pageUrl) {
		await page.goto(pageUrl, { timeout: options.timeout, waitUntil: 'domcontentloaded' });
		await waitForContent(page, options.pageSettleDelay);
	}
	return true;
}

async function testSelect(
	page: Page,
	results: TestResults,
	element: InteractiveElement,
	pageUrl: string,
): Promise<boolean> {
	const label = labelFor(element);
	const found = await page.evaluate(
		`(() => {
			const text = ${JSON.stringify(element.text)};
			const ariaLabel = ${JSON.stringify(element.ariaLabel ?? '')};
			const candidates = ${SCOPED_QUERY}('button[role="combobox"]:not([disabled]), select:not([disabled])', ${JSON.stringify(element.scope)});
			const visible = (item) => item.getClientRects().length > 0;
			const target = candidates.filter(visible).find((item) =>
				(text && (item.textContent || item.getAttribute('aria-label') || '').trim().slice(0, 50) === text) ||
				(ariaLabel && item.getAttribute('aria-label') === ariaLabel)
			);
			if (target) target.click();
			return Boolean(target);
		})()`,
	);
	if (!found) return false;
	await Bun.sleep(300);
	await page.keyboard.press('Escape');
	results.selectsTested++;
	results.addClickedElement(`select "${label}"`, pageUrl, true, 'select-open');
	return true;
}

async function testSwitch(
	page: Page,
	results: TestResults,
	element: InteractiveElement,
	pageUrl: string,
): Promise<boolean> {
	const label = labelFor(element);
	const result = (await page.evaluate(
		`(() => {
			const elementId = ${JSON.stringify(element.elementId ?? '')};
			const text = ${JSON.stringify(element.text)};
			const ariaLabel = ${JSON.stringify(element.ariaLabel ?? '')};
			const switches = ${SCOPED_QUERY}('button[role="switch"]:not([disabled])', ${JSON.stringify(element.scope)});
			const target = switches.find((item) =>
				elementId
					? item.getAttribute('id') === elementId
					: (text && (item.textContent || '').trim().slice(0, 50) === text) ||
						(ariaLabel && item.getAttribute('aria-label') === ariaLabel)
			);
			if (!target) return { found: false, toggled: false };
			const before = target.getAttribute('aria-checked');
			target.click();
			const after = target.getAttribute('aria-checked');
			if (before !== after) target.click();
			return { found: true, toggled: before !== after };
		})()`,
	)) as { found: boolean; toggled: boolean };

	if (!result.found) return false;
	results.switchesTested++;
	results.addClickedElement(
		`switch "${label}"`,
		pageUrl,
		result.toggled,
		'switch-toggle',
		result.toggled ? null : 'state did not change',
	);
	return true;
}

/** Tries one control; false when it was no longer there, so nothing was activated. */
function activate(
	page: Page,
	results: TestResults,
	options: CrawlerOptions,
	element: InteractiveElement,
	pageUrl: string,
): Promise<boolean> {
	if (element.type === 'switch') return testSwitch(page, results, element, pageUrl);
	if (element.type === 'select') return testSelect(page, results, element, pageUrl);
	return testButton(page, results, options, element, pageUrl);
}

export async function testInteractiveElements(
	page: Page,
	results: TestResults,
	options: CrawlerOptions,
	elements: InteractiveElement[],
	pageUrl: string,
): Promise<void> {
	const tested = new Set<string>();
	const activations = { page: 0, shell: 0 };
	let unexercised = 0;
	for (const element of elements) {
		if (shouldSkip(element)) continue;

		const key = `${element.scope}:${element.type}:${labelFor(element)}`;
		if (tested.has(key)) continue;
		tested.add(key);
		if (activations[element.scope] >= MAX_ACTIVATIONS_PER_SCOPE) {
			if (element.scope === 'page') unexercised++;
			continue;
		}

		try {
			if (await activate(page, results, options, element, pageUrl)) {
				activations[element.scope]++;
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			results.addClickedElement(key, pageUrl, false, element.type, message);
		}

		await Bun.sleep(options.interactionDelay);
	}
	if (unexercised > 0) results.addUnexercisedControls(pageUrl, unexercised);
}
