import { afterEach, describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { ApiError } from '../../frontend/src/api/client.ts';
import { getProjectInitFailureLog } from '../../frontend/src/api/projects.ts';
import { useAuthTokenStore } from '../../frontend/src/stores/authTokenStore.ts';

// audit-feature-integration-1793594921-failed-init-log-links-bypass-the-authenticated-api-
// transport: the failed-init log is fetched through the authenticated client, with the stored
// token in the Authorization header and never in the URL, and shown in-app as literal text.
type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const token = ['synthetic', 'init', 'log', 'token'].join('-');

async function withFetch<T>(fn: FetchFn, run: () => Promise<T>): Promise<T> {
	const original = globalThis.fetch;
	globalThis.fetch = fn as typeof fetch;
	try {
		return await run();
	} finally {
		globalThis.fetch = original;
	}
}

afterEach(() => {
	useAuthTokenStore.getState().clearToken();
	useAuthTokenStore.getState().closePrompt();
});

type TestGlobal = { document?: unknown; window?: unknown } & typeof globalThis;

/**
 * Runs with the data-movement trace on and returns every record it wrote to the console sink.
 * @param run The work to trace.
 * @returns The trace records written while it ran.
 */
async function traced(run: () => Promise<unknown>): Promise<unknown[]> {
	const testGlobal = globalThis as TestGlobal;
	const originalWindow = testGlobal.window;
	const originalDocument = testGlobal.document;
	const originals = {
		groupCollapsed: console.groupCollapsed,
		groupEnd: console.groupEnd,
		info: console.info,
	};
	const storage = new Map([['aidd.traceDataMovement', '1']]);
	// Partial double: only the members the trace reads (as api-client.test.ts does).
	testGlobal.window = {
		localStorage: {
			getItem: (key: string) => storage.get(key) ?? null,
			removeItem: (key: string) => storage.delete(key),
			setItem: (key: string, value: string) => storage.set(key, value),
		},
		location: new URL('http://localhost/'),
	} as unknown as TestGlobal['window'];
	delete testGlobal.document;
	const records: unknown[] = [];
	console.groupCollapsed = (() => {}) as typeof console.groupCollapsed;
	console.groupEnd = (() => {}) as typeof console.groupEnd;
	console.info = ((record: unknown) => records.push(record)) as typeof console.info;
	try {
		await run();
	} finally {
		Object.assign(console, originals);
		if (originalWindow === undefined) delete testGlobal.window;
		else testGlobal.window = originalWindow;
		if (originalDocument === undefined) delete testGlobal.document;
		else testGlobal.document = originalDocument;
	}
	return records;
}

describe('failed-init log transport', () => {
	test('a traced read records status and size, never the log text (Morticia #71017)', async () => {
		const text = 'postinstall output that must stay out of the trace\nsecond line';
		const records = await traced(() =>
			withFetch(
				async () => new Response(text, { headers: { 'content-type': 'text/plain' } }),
				async () => await getProjectInitFailureLog('traced'),
			),
		);
		const response = records.find(
			(record) => (record as { operation?: string }).operation === 'api.response',
		) as { status?: string; summary?: Record<string, unknown> } | undefined;
		expect(response?.status).toBe('200');
		expect(response?.summary).toEqual({ bytes: text.length, ok: true, statusText: '' });
		expect(JSON.stringify(records)).not.toContain('postinstall');
		expect(JSON.stringify(records)).not.toContain('second line');
	});

	test('sends the stored token as a header to the bare path and returns the text exactly', async () => {
		useAuthTokenStore.getState().setToken(token);
		const text = 'line one\r\n  indented <b>two</b>\n\nlast line without newline';
		const seen: { headers: Headers; url: string }[] = [];
		const result = await withFetch(
			async (input, init) => {
				seen.push({ headers: new Headers(init?.headers), url: String(input) });
				return new Response(text, {
					headers: { 'content-type': 'text/plain; charset=utf-8' },
				});
			},
			async () => await getProjectInitFailureLog('fail/1 x'),
		);
		expect(result).toBe(text);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.url).toBe('/api/v1/projects/init-failures/fail%2F1%20x/log');
		expect(seen[0]?.url).not.toContain(token);
		expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
	});

	test('a 404 throws an ApiError with the backend message and opens no token prompt', async () => {
		const error = await withFetch(
			async () => Response.json({ error: 'Log file no longer exists' }, { status: 404 }),
			async () => await getProjectInitFailureLog('gone').catch((caught: unknown) => caught),
		);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).status).toBe(404);
		expect((error as ApiError).message).toBe('Log file no longer exists');
		expect(useAuthTokenStore.getState().promptOpen).toBe(false);
	});

	test('a 401 opens the existing access-token prompt', async () => {
		const error = await withFetch(
			async () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
			async () =>
				await getProjectInitFailureLog('guarded').catch((caught: unknown) => caught),
		);
		expect((error as ApiError).status).toBe(401);
		expect(useAuthTokenStore.getState().promptOpen).toBe(true);
	});
});

function renderStates(): Record<string, string> {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InitFailureLogContent } from './src/pages/projects/InitFailureLogDialog.tsx';
import { ProjectInitFailures } from './src/pages/projects/ProjectInitFailures.tsx';

const failure = {
	errorSummary: 'scaffold failed', hasLog: true, id: 'f1', name: 'demo',
	quarantinePath: null, targetPath: 'D:/work/demo', template: 'spernakit',
};
const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
console.log(JSON.stringify({
	empty: renderToStaticMarkup(createElement(InitFailureLogContent, { state: { kind: 'empty' } })),
	error: renderToStaticMarkup(createElement(InitFailureLogContent, {
		state: { kind: 'error', message: 'Log file no longer exists' },
	})),
	page: renderToStaticMarkup(createElement(QueryClientProvider, { client },
		createElement(ProjectInitFailures, { failures: [failure] }))),
	text: renderToStaticMarkup(createElement(InitFailureLogContent, {
		state: { kind: 'text', text: 'first\n<script>alert(1)</script>\n  <b>bold</b>' },
	})),
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, string>;
}

describe('failed-init log viewer', () => {
	const rendered = renderStates();

	test('shows the log literally: newlines kept, markup-shaped text escaped, never parsed', () => {
		expect(rendered.text).toContain(
			'first\n&lt;script&gt;alert(1)&lt;/script&gt;\n  &lt;b&gt;bold&lt;/b&gt;',
		);
		expect(rendered.text).not.toContain('<script>');
		expect(rendered.text).not.toContain('<b>');
	});

	test('has distinct empty and request-error states', () => {
		expect(rendered.empty).toContain('The log is empty.');
		expect(rendered.error).toContain('role="alert"');
		expect(rendered.error).toContain('Could not load the log: Log file no longer exists');
	});

	test('the Projects row offers View log as a button with no link to the guarded route', () => {
		expect(rendered.page).toContain('>View log</button>');
		expect(rendered.page).not.toContain('/api/v1/');
		expect(rendered.page).not.toContain('href=');
	});
});
