import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// worktree-hold-panel-and-recipe-stamp: a held run's details say where its work is, a recipe's
// steps say when they run, and Schedule never drops a ticked hold without saying so.

const HELD = {
	branch: 'aidd/run-run_1',
	head: 'a'.repeat(40),
	includesThisRun: true,
	worktree: 'D:/wt/run_1',
};
const COMMAND = 'aidd land --project-dir D:/p --run run_1';

function render(): Record<string, string> {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { RunHeldLines } from './src/components/shared/run-detail/RunHeldSection.tsx';
import { StepOverviewCard } from './src/pages/recipes/StepOverviewCard.tsx';
import { RecipeLaunchForm } from './src/pages/recipes/RecipeLaunchForm.tsx';

const [held, command] = JSON.parse(process.argv.at(-1));
const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
const page = (element) =>
	renderToStaticMarkup(h(QueryClientProvider, { client }, h(MemoryRouter, null, element)));
const lines = (extra) => renderToStaticMarkup(h(RunHeldLines, { held: { ...held, ...extra } }));
const step = (whenHeld) => renderToStaticMarkup(h(StepOverviewCard, {
	isLast: true,
	step: { configJson: {}, id: 's', name: 'S', stepType: 'skill', ...(whenHeld ? { whenHeld } : {}) },
	stepNumber: 1,
}));
const form = (hold, holdOption) => page(h(RecipeLaunchForm, {
	compact: false, hold, launchBlockedBy: null, launchPending: false, launchTarget: {},
	layout: 'inline', onClose: () => {}, onHoldChange: () => {}, onLaunch: () => {},
	onLaunchTargetChange: () => {}, onProjectChange: () => {}, parameters: {}, projectDir: 'D:/p',
	projects: [{ id: 'p', name: 'p', path: 'D:/p' }],
	recipe: { holdOption, id: 'fix', name: 'fix', parameters: [], steps: [] },
	setParameters: () => {},
}));
console.log(JSON.stringify({
	alone: lines({ command }),
	inSession: lines({}),
	joined: lines({ includesThisRun: false }),
	joinedAlone: lines({ command, includesThisRun: false }),
	only: step('only'),
	skip: step('skip'),
	plain: step(undefined),
	ticked: form(true, { required: false }),
	required: form(true, { required: true }),
	unavailable: form(true, { required: false, unavailable: 'it is an audit' }),
	unticked: form(false, { required: false }),
}));
`;
	const result = Bun.spawnSync(
		[process.execPath, '-e', script, JSON.stringify([HELD, COMMAND])],
		{
			cwd: resolve(import.meta.dir, '../../frontend'),
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		},
	);
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, string>;
}

const NOTE =
	'A scheduled session can&#x27;t hold its work unless the recipe requires it. Uncheck Hold for review to schedule this one.';
const NOTHING = 'Nothing from this step is held for review.';

describe('a held run’s details', () => {
	const shown = render();

	test('give a run on its own the land command, its head and its worktree', () => {
		const alone = shown['alone'] ?? '';
		expect(alone).toContain(COMMAND);
		expect(alone).toContain('aria-label="Copy the aidd land command"');
		for (const text of ['>Head<', HELD.head, HELD.worktree]) expect(alone).toContain(text);
		expect(alone).not.toContain('Branch head now');
	});

	test('give a step of a session the facts and never the command', () => {
		const inSession = shown['inSession'] ?? '';
		for (const text of ['Held for review', HELD.branch, 'Branch head now', HELD.worktree])
			expect(inSession).toContain(text);
		expect(inSession).not.toContain('aidd land');
		expect(inSession).not.toContain(NOTHING);
	});

	test('say plainly when a step added nothing to the branch it joined', () => {
		const joined = shown['joined'] ?? '';
		expect(joined).toContain(HELD.branch);
		expect(joined).toContain(`This branch holds earlier steps&#x27; work. ${NOTHING}`);
		expect(joined).not.toContain('Held for review<');
		expect(joined).not.toContain('aidd land');
	});

	// Jimmy on 76a14a2e: a run outside a session that joined a hold isn't shown as the held work.
	test('say so for a run on its own that added nothing, without offering the hold as its own', () => {
		const joinedAlone = shown['joinedAlone'] ?? '';
		expect(joinedAlone).toContain(HELD.branch);
		expect(joinedAlone).toContain(
			'This branch holds earlier runs&#x27; work. Nothing from this run is held for review.',
		);
		expect(joinedAlone).not.toContain('Held for review on');
		expect(joinedAlone).not.toContain('aidd land');
	});

	test('mark the held lines with a label like Commits, not a heading', () => {
		expect(shown['inSession']).not.toContain('<h4');
	});
});

describe('a recipe’s steps', () => {
	const shown = render();

	test('say beside their type when a held session runs them', () => {
		expect(shown['only']).toContain('Only when held');
		expect(shown['skip']).toContain('Not when held');
		for (const label of ['Only when held', 'Not when held'])
			expect(shown['plain']).not.toContain(label);
	});
});

describe('Schedule', () => {
	const shown = render();
	const schedule = (markup = '') => /<(a|button)[^>]*>Schedule<\/\1>/u.exec(markup)?.[0] ?? '';

	test('is off, and says why, while the person’s own tick asks for a hold', () => {
		const ticked = shown['ticked'] ?? '';
		const button = schedule(ticked);
		expect(button).toMatch(/^<button/u);
		expect(button).toContain('disabled=""');
		const describedBy = /aria-describedby="([^"]+)"/u.exec(button)?.[1];
		expect(ticked).toContain(`id="${describedBy}">${NOTE}`);
	});

	test('stays a link when the recipe requires the hold, can’t hold, or isn’t ticked', () => {
		for (const name of ['required', 'unavailable', 'unticked']) {
			expect(schedule(shown[name])).toMatch(
				/^<a [^>]*href="\/scheduled\?type=recipe&amp;id=fix"/u,
			);
			expect(shown[name]).not.toContain(NOTE);
		}
	});
});
