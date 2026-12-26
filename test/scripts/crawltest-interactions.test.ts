import { expect, test } from 'bun:test';
import type { Page } from 'puppeteer';

import {
	getInteractiveElements,
	testInteractiveElements,
} from '../../scripts/crawltest-interactions.ts';
import { TestResults } from '../../scripts/crawltest-results.ts';

const PAGE_URL = 'http://127.0.0.1:3210/audits';

const options = {
	baseUrl: 'http://127.0.0.1:3210',
	contentMinLength: 10,
	interactionDelay: 0,
	pageSettleDelay: 0,
	screenshotDirectory: '',
	timeout: 1000,
};

interface FakeButton {
	clicks: number;
	closest: (selector: string) => null | object;
	getAttribute: (name: string) => null | string;
	getClientRects: () => object[];
	textContent: string;
}

function button(text: string, inMain: boolean, ariaLabel: null | string = null): FakeButton {
	return {
		clicks: 0,
		closest: (selector) => (inMain && selector === 'main' ? {} : null),
		getAttribute: (name) => (name === 'aria-label' ? ariaLabel : null),
		getClientRects: () => [{}],
		textContent: text,
	};
}

/** A page whose in-page scripts run against a document that holds only these buttons. */
function fakePage(buttons: FakeButton[]): Page {
	const document = {
		querySelectorAll: (selector: string) =>
			selector.startsWith('button:not([disabled])') ? buttons : [],
	};
	const run = (script: string): unknown =>
		new Function('document', `return ${script}`)(document) as unknown;
	return {
		evaluate: async (script: string) => run(script),
		evaluateHandle: async (script: string) => {
			const target = run(script) as FakeButton | null;
			return {
				asElement: () =>
					target && {
						click: async () => {
							target.clicks++;
						},
						dispose: async () => undefined,
					},
				dispose: async () => undefined,
			};
		},
		url: () => PAGE_URL,
	} as unknown as Page;
}

async function exercise(buttons: FakeButton[], vanished: string[] = []): Promise<TestResults> {
	const results = new TestResults();
	const elements = await getInteractiveElements(fakePage(buttons), ['page', 'shell']);
	const left = buttons.filter((item) => !vanished.includes(item.textContent));
	await testInteractiveElements(fakePage(left), results, options, elements, PAGE_URL);
	return results;
}

const shell = Array.from({ length: 6 }, (_, index) => `Shell ${index}`);

test('shell controls never use up the activations of the page itself', async () => {
	const inPage = button('Filter by severity', true);
	const buttons = [...shell.map((text) => button(text, false)), inPage];

	const results = await exercise(buttons);

	expect(inPage.clicks).toBe(1);
	expect(buttons.map((item) => item.clicks)).toEqual(buttons.map(() => 1));
	expect(results.unexercisedControls).toEqual([]);
}, 15_000);

test('a page control is not mistaken for a shell control with the same name', async () => {
	const [inShell, inPage] = [button('Report', false), button('Report', true)];

	await exercise([inShell, inPage]);

	expect([inShell.clicks, inPage.clicks]).toEqual([1, 1]);
});

test('a control that has gone uses no activation, and what the budget leaves is recorded', async () => {
	const names = ['Gone 1', 'Gone 2', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];
	const buttons = [...names, 'Delete all'].map((text) => button(text, true));

	const results = await exercise(buttons, ['Gone 1', 'Gone 2']);

	expect(results.clickedElements).toHaveLength(6);
	expect(buttons.slice(2).map((item) => item.clicks)).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
	expect(results.generateReport().unexercisedControls).toEqual([{ count: 1, url: PAGE_URL }]);
}, 15_000);

test('a control that acts on one click is never clicked, by its text or by its label', async () => {
	const acting = [
		button('Restart', true),
		button('Audits Enabled', true),
		button('Shutdown', true),
		button('Go', true, 'Restart app'),
		button('Again', true, 'Continue aidd with a follow-up run'),
	];

	const results = await exercise([...acting, button('Stages', true)]);

	expect(acting.map((item) => item.clicks)).toEqual(acting.map(() => 0));
	expect(results.clickedElements.map((item) => item.selector)).toEqual(['button "Stages"']);
});
