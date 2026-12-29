import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { ApiError } from '../../frontend/src/api/client.ts';
import { readRecordRefusal } from '../../frontend/src/lib/recordRefusal.ts';
import { recipeRecordRefusal } from '../../frontend/src/pages/recipes/recipe-launch.ts';

const sentence = "Record 'export' is already completed.";
const body = { code: 'record_refused', error: sentence, record: 'export' };
const refused = new ApiError(sentence, 409, body);

describe('a launch refused over its record', () => {
	test('is told apart from every other failed launch', () => {
		expect(readRecordRefusal(refused)).toEqual({ message: sentence, record: 'export' });
		expect(readRecordRefusal(new ApiError(sentence, 400, body))).toBeUndefined();
		expect(readRecordRefusal(new ApiError('busy', 409, { error: 'busy' }))).toBeUndefined();
		expect(readRecordRefusal(new Error(sentence))).toBeUndefined();
	});

	test('is shown at the field that holds the record, until the form asks something else', () => {
		const sent = { id: 'coding', parameters: { feature: 'export' }, projectDir: 'D:/a' };
		const launch = { error: refused, variables: sent };
		const shown = { message: sentence, parameter: 'feature' };
		expect(recipeRecordRefusal(launch, sent)).toEqual(shown);
		const noted = { ...sent, parameters: { feature: 'export', note: 'x' } };
		expect(recipeRecordRefusal(launch, noted)).toEqual(shown);
		const other = { ...sent, parameters: { feature: 'import' } };
		expect(recipeRecordRefusal(launch, other)).toBeNull();
		expect(recipeRecordRefusal(launch, { ...sent, projectDir: 'D:/b' })).toBeNull();
		expect(recipeRecordRefusal(launch, { ...sent, id: 'other' })).toBeNull();
		expect(recipeRecordRefusal({ error: null, variables: sent }, sent)).toBeNull();
	});

	test('is shown under the fields when the recipe itself names the record', () => {
		const sent = { id: 'coding', parameters: { note: 'x' }, projectDir: 'D:/a' };
		const shown = recipeRecordRefusal({ error: refused, variables: sent }, sent);
		expect(shown).toEqual({ message: sentence, parameter: null });
	});
});

function render(parameter: null | string): string {
	const recipe = {
		id: 'coding',
		name: 'coding',
		parameters: [{ name: 'note' }, { name: 'feature' }],
		steps: [{ configJson: {}, id: 'a', name: 'A', stepType: 'aidd-cli' }],
	};
	const props = {
		launchBlockedBy: null,
		launchPending: false,
		launchTarget: {},
		panelId: 'panel',
		parameters: { feature: 'export', note: 'kept' },
		projectDir: 'D:/a',
		projects: [{ id: 'a', name: 'a', path: 'D:/a' }],
		recipe,
		recordRefusal: { message: sentence, parameter },
	};
	const script = [
		"import { QueryClient, QueryClientProvider } from '@tanstack/react-query';",
		"import { createElement as h } from 'react';",
		"import { renderToStaticMarkup } from 'react-dom/server';",
		"import { MemoryRouter } from 'react-router';",
		"import { RecipeQuickLaunchPanel } from './src/pages/recipes/RecipeQuickLaunchPanel.tsx';",
		'const client = new QueryClient();',
		'const no = () => {};',
		`const props = { ...${JSON.stringify(props)}, onClose: no, onLaunch: no, onLaunchTargetChange: no, setParameters: no, setProjectDir: no };`,
		'console.log(renderToStaticMarkup(h(QueryClientProvider, { client }, h(MemoryRouter, null, h(RecipeQuickLaunchPanel, props)))));',
	].join('\n');
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return result.stdout.toString().replaceAll('&#x27;', "'");
}

describe('the launch dialog', () => {
	test('puts the sentence beside the record field and keeps what was entered', () => {
		const markup = render('feature');
		expect(markup.split(sentence)).toHaveLength(2);
		const at = markup.indexOf(sentence);
		// After the record's own input, which is the one marked invalid and described by it.
		const input = markup.indexOf('value="export"');
		expect(input).toBeGreaterThan(markup.indexOf('value="kept"'));
		expect(at).toBeGreaterThan(input);
		const [marked] = /<input[^>]*aria-invalid="true"[^>]*>/u.exec(markup) ?? [];
		expect(marked).toContain('value="export"');
		const [, id] = /<[^>]*id="([^"]+)"[^>]*>[^<]*$/u.exec(markup.slice(0, at)) ?? [];
		expect(marked).toContain(id ?? 'no id');
	});

	test('says it once, as an alert, when no field holds the record', () => {
		const markup = render(null);
		expect(markup.split(sentence)).toHaveLength(2);
		expect(markup).toMatch(/role="alert"[^>]*>Record 'export'/u);
		expect(markup).not.toContain('aria-invalid="true"');
	});
});
