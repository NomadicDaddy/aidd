import { describe, expect, test } from 'bun:test';

import {
	addedLines,
	documentedScenarioChanges,
	findScenarioLosses,
	parseScenarios,
} from '../../cli/src/orchestrator/run/scenario-catalog-parse.ts';

// The catalogue shapes in the fleet today: numbered items with indented continuations (most apps),
// and tables keyed by their first cell (summon's Workflow column, repose's S1-S37 ids).

describe('scenario catalogue parsing', () => {
	test('numbered items keep their continuation lines', () => {
		const scenarios = parseScenarios(
			'1. Verify `a` works\n   across lines.\n2. Verify b.\n\n---\n',
		);

		expect([...scenarios]).toEqual([
			['1', 'Verify `a` works across lines.'],
			['2', 'Verify b.'],
		]);
	});

	test('table rows are keyed by their first cell, and headers and separators are skipped', () => {
		const text = [
			'| Workflow        | Expected result |',
			'| --------------- | --------------- |',
			'| Register a name | Exact resume ID |',
			'',
			'| Id | Scenario |',
			'| -- | -------- |',
			'| S1 | Launch   |',
		].join('\n');

		expect([...parseScenarios(text).keys()]).toEqual(['register a name', 's1']);
	});

	test('each scenario is compared with its own earlier text, and only rewraps pass', () => {
		const before = '1. Run `demo a` and check\n   the output.\n2. Run `demo b`.\n';

		// A rewrap, and an appended scenario, are not changes.
		const rewrapped = '1. Run `demo a`\n   and check the output.\n2. Run `demo b`.\n3. New.\n';
		expect(findScenarioLosses(before, rewrapped)).toEqual([]);

		// Swapping two scenarios' values changes both, though every value is still in the file.
		const swapped = '1. Run `demo b` and check the output.\n2. Run `demo a`.\n';
		expect(findScenarioLosses(before, swapped)).toEqual([
			{ id: '1', kind: 'changed', lostValues: ['demo a'] },
			{ id: '2', kind: 'changed', lostValues: ['demo b'] },
		]);

		// A value kept only in the footer still counts as lost from its scenario.
		const footer = '1. Run it and check the output.\n2. Run `demo b`.\n\n- Also `demo a`.\n';
		expect(findScenarioLosses(before, footer)).toEqual([
			{ id: '1', kind: 'changed', lostValues: ['demo a'] },
		]);
	});

	test('the line diff finds a new entry whose heading repeats an old one', () => {
		const before = '## Old\n\nCorrected or retired scenarios:\n\n- 1: x, because y\n';
		const after = `## New\n\nCorrected or retired scenarios:\n\n- 5: z, because w\n\n${before}`;

		expect(addedLines(before, after)).toEqual([
			'## New',
			'',
			'Corrected or retired scenarios:',
			'',
			'- 5: z, because w',
			'',
		]);
		expect([...documentedScenarioChanges(before, after)]).toEqual(['5']);
	});

	test('an entry appended at the end, or inserted mid-file, is found too', () => {
		const before = '## A\n\nkept\n\n## B\n\nkept\n';
		const entry =
			'Corrected or retired scenarios:\n- S4: gone, because the route was removed\n';

		expect([...documentedScenarioChanges(before, `${before}${entry}`)]).toEqual(['s4']);
		const inserted = before.replace('## B', `${entry}\n## B`);
		expect([...documentedScenarioChanges(before, inserted)]).toEqual(['s4']);
	});

	// farwake and g5 number their scenarios as headings, each with steps that restart at 1.
	const SECTIONED = [
		'# Testing Scenarios',
		'',
		'## 0. Readiness',
		'',
		'1. `bun run start` reports ready.',
		'2. `GET /api/health` is 200.',
		'',
		'## 1. Registration',
		'',
		'1. Register a captain.',
		'2. Land on `/play` with 4,000 credits.',
		'',
		'### Acceptance',
		'',
		'The captain appears in Rankings.',
		'',
		'## Status note',
		'',
		'1. Not a scenario.',
		'',
	].join('\n');

	test('a catalogue with numbered headings is keyed by heading, steps included', () => {
		expect([...parseScenarios(SECTIONED).keys()]).toEqual(['0', '1']);

		// A changed step marks its own section, though another section has a step 2 as well.
		const changed = SECTIONED.replace('with 4,000 credits', 'with some credits');
		expect(findScenarioLosses(SECTIONED, changed)).toEqual([
			{ id: '1', kind: 'changed', lostValues: [] },
		]);
		// A nested heading and its body belong to the scenario above it (Roger #73197).
		const acceptance = SECTIONED.replace('appears in Rankings', 'appears somewhere');
		expect(findScenarioLosses(SECTIONED, acceptance)).toEqual([
			{ id: '1', kind: 'changed', lostValues: [] },
		]);
		// Text under an unnumbered heading at the same level belongs to no scenario.
		expect(
			findScenarioLosses(SECTIONED, SECTIONED.replace('Not a scenario', 'Still not')),
		).toEqual([]);
	});

	test('lines inside a fenced code block are never headings or rules', () => {
		// Morticia #73200 / #73218: a shell comment in a fence closed the scenario, so the check
		// after the fence went unguarded.
		const fenced = [
			'## 1. Login',
			'',
			'1. Open the page.',
			'',
			'```sh',
			'# start the server',
			'bun run start --flag',
			'---',
			'```',
			'',
			'Expect exit `2`.',
			'',
			'## 2. Logout',
			'',
			'1. Log out.',
			'',
		].join('\n');

		expect([...parseScenarios(fenced).keys()]).toEqual(['1', '2']);
		expect(findScenarioLosses(fenced, fenced.replace('Expect exit `2`.\n', ''))).toEqual([
			{ id: '1', kind: 'changed', lostValues: ['2'] },
		]);
		expect(findScenarioLosses(fenced, fenced.replace('--flag', '--other'))).toEqual([
			{ id: '1', kind: 'changed', lostValues: [] },
		]);
	});

	test('a longer fence is closed only by a marker at least as long (Roger #73265)', () => {
		const nested = [
			'## 1. Docs example',
			'',
			'````md',
			'```sh',
			'# a comment',
			'```',
			'````',
			'',
			'Expect exit `2`.',
			'',
			'## 2. Next',
			'',
			'1. Continue.',
			'',
		].join('\n');

		expect([...parseScenarios(nested).keys()]).toEqual(['1', '2']);
		expect(findScenarioLosses(nested, nested.replace('Expect exit `2`.\n', ''))).toEqual([
			{ id: '1', kind: 'changed', lostValues: ['2'] },
		]);
	});

	test('a documented item that wraps onto a second line still counts', () => {
		const before = '## [2026-11-27]\n\nOlder entry.\n';
		const entry = [
			'## [2026-11-28] - Project artifact refresh',
			'',
			'Corrected or retired scenarios:',
			'',
			'- 13: Increased the sweep from ten to eleven panels, because',
			'  `apps/web/src/pages/PlayPanelDeck.tsx` registers the Planets panel.',
			'- 17: Replaced the cargo expectation, because `salvage.ts`',
			'  calculates the share.',
			'',
		].join('\n');

		expect([...documentedScenarioChanges(before, `${entry}\n${before}`)]).toEqual(['13', '17']);
	});
});
