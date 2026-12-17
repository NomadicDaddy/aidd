import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const COMMAND = 'aidd land --project-dir "D:/my app" --run run_1';

function render(): Record<string, string> {
	const script = String.raw`
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HeldWorkNote } from './src/components/shared/HeldWorkNote.tsx';
import { HoldForReviewField } from './src/components/shared/HoldForReviewField.tsx';

const field = (props) => renderToStaticMarkup(
	createElement(HoldForReviewField, { checked: false, onChange: () => undefined, ...props }),
);
const unavailable = 'step “Run all audits” is an audit';
console.log(JSON.stringify({
	free: field({ option: { required: false } }),
	ticked: field({ checked: true }),
	locked: field({ option: { required: true } }),
	recipe: field({ checked: true, option: { required: true, unavailable } }),
	suggestion: field({ option: { required: false, unavailable: 'it is an audit' }, subject: 'suggestion' }),
	note: renderToStaticMarkup(createElement(HeldWorkNote, {
		held: { branch: 'aidd/run-run_1', command: process.argv.at(-1) },
	})),
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script, COMMAND], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, string>;
}

const input = (markup = '') => /<input[^>]*>/u.exec(markup)?.[0] ?? '';

describe('the hold option and what it leaves', () => {
	const shown = render();

	test('is the person’s choice unless the server says otherwise', () => {
		for (const name of ['free', 'ticked'])
			expect(input(shown[name])).not.toContain('disabled=""');
		expect(input(shown['free'])).not.toContain('checked=""');
		expect(input(shown['ticked'])).toContain('checked=""');
	});

	test('is ticked and locked when the recipe requires it', () => {
		expect(input(shown['locked'])).toContain('checked=""');
		expect(input(shown['locked'])).toContain('disabled=""');
		expect(shown['locked']).toContain('This recipe always keeps its work on its own branch');
	});

	test('is unticked and disabled with the reason when it can’t hold', () => {
		for (const name of ['recipe', 'suggestion']) {
			expect(input(shown[name])).not.toContain('checked=""');
			expect(input(shown[name])).toContain('disabled=""');
		}
		expect(shown['recipe']).toContain(
			'Not available for this recipe: step “Run all audits” is an audit.',
		);
		expect(shown['suggestion']).toContain('Not available for this suggestion: it is an audit.');
	});

	test('is asked again when an open launch form changes recipe', async () => {
		const page = '../../frontend/src/pages/recipes/detail/RecipeOverviewMode.tsx';
		const source = await Bun.file(resolve(import.meta.dir, page)).text();
		expect(source).toContain('<RecipeLaunchPanel key={recipe.id}');
	});

	test('names the branch and the whole command, with a way to copy it', () => {
		expect(shown['note']).toContain('aidd/run-run_1</code>. After review, land it with:');
		expect(shown['note']).toContain(COMMAND.replaceAll('"', '&quot;'));
		expect(shown['note']).toContain('aria-label="Copy the aidd land command"');
	});
});
