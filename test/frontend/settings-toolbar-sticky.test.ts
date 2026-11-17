import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

interface ToolbarState {
	dirty: boolean;
	saveBlockReason: null | string;
}

function renderToolbar({ dirty, saveBlockReason }: ToolbarState): string {
	const script = [
		"import { createElement } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { PageRail } from './src/components/shared/PageRail.tsx';",
		"import { SettingsToolbar } from './src/pages/settings/SettingsToolbar.tsx';",
		`console.log(renderToStaticMarkup(createElement(PageRail, { rail: 'bounded' }, createElement(SettingsToolbar, {
			activeTab: 'workspace',
			dirty: ${String(dirty)},
			dirtyTabs: new Set(${dirty ? "['workspace']" : '[]'}),
			onChange: () => {},
			onDiscard: () => {},
			onSave: () => {},
			saveBlockReason: ${JSON.stringify(saveBlockReason)},
			savePending: false,
		}))));`,
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

/** The markup of the button row: the element that holds Discard, up to the end of Save Settings. */
function buttonRow(html: string): string {
	const discard = html.indexOf('Discard');
	const start = html.lastIndexOf(
		'<div class="flex shrink-0 items-center justify-end gap-2',
		discard,
	);
	const end = html.indexOf('Save Settings', discard);
	if (start < 0 || end < 0) throw new Error(`no button row in ${html}`);
	return html.slice(start, end);
}

/* remediation-20261105-settings-toolbar-design-sweep criteria 1 and 3: the pinned toolbar is opaque,
   and at rest it is one row, its "nothing to save" line beside Discard; the amber and red states
   keep their own row. */
describe('settings toolbar while pinned', () => {
	test('the sticky surface is opaque and unblurred', () => {
		const html = renderToolbar({ dirty: false, saveBlockReason: null });
		expect(html).toContain('sm:sticky');
		expect(html).not.toContain('backdrop-blur');
		expect(html).not.toContain('bg-card/95');
	});

	test('at rest the status line sits in the button row, so the bar is one row', () => {
		const html = renderToolbar({ dirty: false, saveBlockReason: null });
		const row = buttonRow(html);
		expect(row).toContain('id="settings-toolbar-status"');
		expect(row).toContain('No unsaved changes on this tab.');
		expect(html.match(/id="settings-toolbar-status"/g)).toHaveLength(1);
	});

	test('below 68rem the resting line keeps its own row, so the tabs keep their width', () => {
		// At 1280 the inline line took about 190px from the tab strip and clipped Control Panel
		// (the 22f0cf83 capture). The inline copy hides below 68rem and a plain copy shows there.
		const html = renderToolbar({ dirty: false, saveBlockReason: null });
		expect(buttonRow(html)).toContain('<div class="@max-[68rem]:hidden">');
		const rest = html.slice(html.indexOf('Save Settings'));
		expect(rest).toMatch(
			/<p class="[^"]*@min-\[68rem\]:hidden[^"]*">No unsaved changes on this tab\.<\/p>/u,
		);
	});

	test.each([
		['unsaved changes', { dirty: true, saveBlockReason: null }, 'Unsaved changes on this tab.'],
		[
			'a blocked save',
			{ dirty: true, saveBlockReason: 'Fix the roots first.' },
			'Fix the roots first.',
		],
	] as const)('with %s the status keeps its own row', (_name, state, message) => {
		const html = renderToolbar(state);
		const row = buttonRow(html);
		expect(row).not.toContain('id="settings-toolbar-status"');
		expect(html).toContain(message);
		expect(html.indexOf('id="settings-toolbar-status"')).toBeGreaterThan(
			html.indexOf('Save Settings'),
		);
		expect(html.match(/id="settings-toolbar-status"/g)).toHaveLength(1);
	});
});
