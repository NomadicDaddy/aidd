import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const FRONTEND_ROOT = resolve(import.meta.dir, '../../frontend');

function run(script: string): string {
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND_ROOT,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

function renderButton(variant: string): string {
	return run(String.raw`
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from './src/components/ui/button.tsx';
console.log(renderToStaticMarkup(createElement(Button, { 'aria-pressed': true, variant: '${variant}' }, 'Import Existing')));
`);
}

function activeSegmentClasses(disabled = false): string {
	const markup = run(String.raw`
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SegmentedControl } from './src/components/ui/segmented-control.tsx';
console.log(renderToStaticMarkup(createElement(SegmentedControl, {
	ariaLabel: 'View',
	onChange: () => {},
	options: [{ disabled: ${String(disabled)}, label: 'Pretty', value: 'pretty' }, { label: 'Raw', value: 'raw' }],
	value: 'pretty',
})));
`);
	const active = /<button[^>]*aria-pressed="true"[^>]*class="([^"]*)"/u.exec(markup);
	const reversed = /<button[^>]*class="([^"]*)"[^>]*aria-pressed="true"/u.exec(markup);
	const classes = active?.[1] ?? reversed?.[1];
	if (!classes) throw new Error(`no pressed segment in ${markup}`);
	return classes;
}

/* remediation-20261105-button-design-sweep criterion 3: an on toggle (aria-pressed) must look on at
   rest, not only while the pointer that pressed it is still over it. The resting look is TabList's
   subtle selection. Secondary and ghost carry it; primary is already the teal plate; SegmentedControl
   keeps its own raised tile. */
describe('pressed toggle state', () => {
	test.each(['secondary', 'ghost'])(
		'a pressed %s toggle rests in the subtle selection',
		(variant) => {
			const markup = renderButton(variant);
			expect(markup).toContain('aria-pressed="true"');
			for (const token of [
				'aria-pressed:border-accent',
				'aria-pressed:bg-accent-muted',
				'aria-pressed:text-accent-muted-foreground',
				'aria-pressed:hover:bg-accent-muted',
			]) {
				expect(markup).toContain(token);
			}
		},
	);

	test('primary takes no pressed override: its plate already reads as on', () => {
		expect(renderButton('primary')).not.toContain('aria-pressed:bg-accent-muted');
	});

	test('the active segment keeps its raised tile instead of the toggle selection', () => {
		const classes = activeSegmentClasses();
		expect(classes).toContain('aria-pressed:bg-raised');
		expect(classes).toContain('aria-pressed:text-raised-foreground');
		expect(classes).not.toContain('aria-pressed:bg-accent-muted');
		expect(classes).not.toContain('aria-pressed:text-accent-muted-foreground');
	});

	test('a disabled active segment stays a bare label, as before the pressed state', () => {
		// The Projects view switch is disabled while intake is open; its active segment was drawn
		// transparent, and neither the raised tile nor the toggle selection may land on it.
		const classes = activeSegmentClasses(true);
		expect(classes).toContain('aria-pressed:bg-transparent');
		expect(classes).toContain('aria-pressed:border-transparent');
		expect(classes).not.toContain('aria-pressed:bg-raised');
		expect(classes).not.toContain('aria-pressed:bg-accent-muted');
	});
});
