import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

function render(): string {
	const script = String.raw`
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SegmentedControl } from './src/components/ui/segmented-control.tsx';

console.log(renderToStaticMarkup(createElement(SegmentedControl, {
	ariaLabel: 'Event kind',
	onChange: () => {},
	options: [
		{ count: 12, label: 'Features', value: 'features' },
		{ ariaLabel: 'Active', count: 3, countAriaHidden: true, label: 'Active', value: 'active' },
	],
	value: 'features',
})));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

/** The text a screen reader takes from a button: everything outside aria-hidden spans. */
function spokenText(button: string): string {
	return button
		.replaceAll(/<span aria-hidden="true"[^>]*>[^<]*<\/span>/gu, '')
		.replaceAll(/<[^>]+>/gu, '');
}

describe('a segmented option with a count', () => {
	const markup = render();
	const buttons = markup.match(/<button[\s\S]*?<\/button>/gu) ?? [];

	test('reads its count apart from the label, not fused to it', () => {
		const features = buttons.find((button) => button.includes('Features'));
		expect(features).toBeDefined();
		// Before: the count span sat beside the word, so the name read 'Features12'.
		expect(spokenText(features ?? '')).toBe('Features (12)');
		expect(features).toContain('<span class="sr-only"> (12)</span>');
	});

	test('an option whose name already carries its count adds nothing', () => {
		const active = buttons.find((button) => button.includes('aria-label="Active"'));
		expect(active).toBeDefined();
		expect(active).not.toContain('sr-only');
		expect(spokenText(active ?? '')).toBe('Active');
	});
});
