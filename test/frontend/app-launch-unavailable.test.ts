import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const frontendRoot = resolve(import.meta.dir, '../../frontend');

function renderLaunchStates(): Record<string, string> {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppLaunchControl } from './src/components/shared/AppLaunchControl.tsx';

const results = {};
for (const compact of [false, true]) {
	for (const state of ['unavailable', 'stopped', 'running', 'crashed', 'loading']) {
		const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
		const status = state === 'loading' ? undefined : {
			command: state === 'unavailable' ? '' : 'bun run dev',
			pid: state === 'running' ? 42 : null,
			status: state === 'unavailable' ? 'stopped' : state,
		};
		results[state + (compact ? 'Compact' : 'Detail')] = renderToStaticMarkup(
			createElement(QueryClientProvider, { client }, createElement(AppLaunchControl, {
				accessibleContext: 'example-project', compact, projectId: 'fixture',
				selfFetch: false, status,
			})),
		);
	}
}
console.log(JSON.stringify(results));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: frontendRoot,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, string>;
}

describe('app launch unavailable presentation', () => {
	const rendered = renderLaunchStates();

	test('both densities render a neutral non-action with an accessible reason and context', () => {
		for (const density of ['Compact', 'Detail']) {
			const markup = rendered[`unavailable${density}`] ?? '';
			expect(markup).toContain('text-xs text-muted-foreground');
			expect(markup).toContain(
				'title="App launch unavailable — no dev or start script configured"',
			);
			expect(markup).toContain(
				'App launch unavailable — no dev or start script configured — example-project',
			);
			expect(markup).not.toContain('<button');
			expect(markup).not.toContain('<svg');
			expect(markup).not.toContain('tabindex');
		}
		expect(rendered.unavailableCompact).toContain('aria-hidden="true">No start script</span>');
		expect(rendered.unavailableDetail).toContain(
			'aria-hidden="true">App launch unavailable — no dev/start script</span>',
		);
	});

	test('transient and actionable states retain their buttons, names and icons', () => {
		for (const density of ['Compact', 'Detail']) {
			for (const [state, action, icon] of [
				['stopped', 'Start', 'play'],
				['running', 'Stop', 'square'],
				['crashed', 'Restart', 'triangle-alert'],
			]) {
				const markup = rendered[`${state}${density}`] ?? '';
				expect(markup).toContain('<button');
				expect(markup).toContain(`aria-label="${action} app — example-project"`);
				expect(markup).toContain(`lucide-${icon}`);
				expect(markup).not.toContain('disabled=""');
			}
			const loading = rendered[`loading${density}`] ?? '';
			expect(loading).toContain('disabled=""');
			expect(loading).toContain('Checking app launch status — example-project');
			expect(loading).toContain('animate-spin');
		}
	});
});
