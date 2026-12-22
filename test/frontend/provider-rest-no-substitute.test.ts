import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// Both renders run in a child so their module mocks stay out of the rest of the suite.
function runInFrontend(script: string): string {
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout);
}

interface ShownRefusal {
	actionLabel: null | string;
	cancelLabel: null | string;
	description: string;
	message: string;
	thrown: string;
}

// The panel's question when the server refuses with no alternative: what the person is shown.
function showRefusalWithoutAlternative(): ShownRefusal {
	const script = String.raw`
import { mock } from 'bun:test';

const shown = [];
mock.module('sonner', () => ({
	toast: {
		warning: (message, options) => {
			shown.push({ message, options });
			options.onDismiss();
		},
	},
}));
const { ApiError } = await import('./src/api/client.ts');
const { launchHonoringRest } = await import('./src/lib/providerRestRefusal.ts');
const message =
	'native is resting until 17:40 (weekly limit); no substitute is allowed for native in config (providerRestSubstitutes)';
const refusal = new ApiError(message, 409, {
	alternative: null,
	backend: 'native',
	code: 'provider_resting',
	error: message,
	reason: 'weekly limit',
	retryAt: null,
	until: '2026-10-09T22:40:00.000Z',
});
let thrown = '';
try {
	await launchHonoringRest({ backend: 'native' }, () => Promise.reject(refusal));
} catch (error) {
	thrown = error === refusal ? 'the refusal' : String(error);
}
const first = shown[0];
console.log(JSON.stringify({
	actionLabel: first.options.action?.label ?? null,
	cancelLabel: first.options.cancel?.label ?? null,
	description: first.options.description,
	message: first.message,
	thrown,
}));
`;
	return JSON.parse(runInFrontend(script)) as ShownRefusal;
}

function renderSettingsCard(substitutes: Record<string, string[]>): string {
	const script = String.raw`
import { mock } from 'bun:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const idle = { isPending: false, mutate: () => {} };
mock.module('./src/hooks/useProviderRest.ts', () => ({
	useClearProviderRest: () => idle,
	useProviderRest: () => ({
		data: {
			autoRestBackends: ['claude-code', 'codex', 'grok'],
			rests: [],
			substitutes: ${JSON.stringify(substitutes)},
		},
		dataUpdatedAt: Date.parse('2026-10-09T15:00:00.000Z'),
		isError: false,
	}),
	useSetProviderRest: () => idle,
}));
const { ProviderRestSection } = await import('./src/pages/settings/ProviderRestSection.tsx');
console.log(renderToStaticMarkup(h(ProviderRestSection)));
`;
	return runInFrontend(script);
}

describe('the panel when no substitute is allowed', () => {
	test('the refusal question names the rest, offers only Run anyway, and cancels on close', () => {
		const shown = showRefusalWithoutAlternative();
		expect(shown.message).toStartWith('native is resting until 17:40 (weekly limit)');
		expect(shown.description).toBe(
			'No substitute allowed for it is free. Run on it anyway, or close this to cancel.',
		);
		expect(shown.actionLabel).toBeNull();
		expect(shown.cancelLabel).toBe('Run anyway');
		expect(shown.thrown).toBe('the refusal');
	});

	test('Settings says aidd never substitutes unasked, and that none is allowed', () => {
		const markup = renderSettingsCard({});
		expect(markup).toContain(
			'aidd never moves a launch to another backend unless you allow it',
		);
		expect(markup).toContain('providerRestSubstitutes');
		expect(markup).toContain('): none');
	});

	test('Settings lists each allowed substitute against its resting backend', () => {
		const markup = renderSettingsCard({ native: ['codex', 'claude-code'] });
		expect(markup).toMatch(/Native may use Codex, then Claude Code/i);
		expect(markup).not.toContain('): none');
	});
});
