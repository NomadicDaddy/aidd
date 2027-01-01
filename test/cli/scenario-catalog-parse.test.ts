import { describe, expect, test } from 'bun:test';

import {
	addedLines,
	documentedScenarioChanges,
} from '../../cli/src/orchestrator/run/scenario-catalog-changelog.ts';
import {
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

	// wopr-decryptor's shape: `#### Scenario 1.2: Title` under unnumbered `### Group` headings.
	const GROUPED = [
		'## Scenario Groups',
		'',
		'### Group 1: Core Initialization (core-initialization)',
		'',
		'#### Scenario 1.1: Default instantiation',
		'',
		'1. Open `bare.html` in browser',
		'2. **Pass**: All elements visible',
		'',
		'#### Scenario 1.2: Missing container throws error',
		'',
		'1. In browser console: `new WOPRDecryptor({})`',
		'2. **Pass**: `Error: container is required` is thrown',
		'',
		'##### Notes',
		'',
		'Runs in any browser.',
		'',
		'### Group 2: Decryption Animation (decryption-animation)',
		'',
		'Group 2 covers the animation.',
		'',
		'#### Scenario 2.1: Animation starts and progresses',
		'',
		'1. Call `start()`',
		'',
	].join('\n');

	test('`Scenario 1.2:` headings at any level key their whole sections (Roger #73376)', () => {
		expect([...parseScenarios(GROUPED).keys()]).toEqual(['1.1', '1.2', '2.1']);
		expect(parseScenarios('## Scenario 7: Top level\n\n1. Step.\n').get('7')).toBe(
			'Top level 1. Step.',
		);

		// Deleting a whole scenario is reported as that scenario lost.
		const start = GROUPED.indexOf('#### Scenario 1.2');
		const dropped = GROUPED.slice(0, start) + GROUPED.slice(GROUPED.indexOf('### Group 2'));
		expect(findScenarioLosses(GROUPED, dropped)).toEqual([
			{
				id: '1.2',
				kind: 'omitted',
				lostValues: ['new WOPRDecryptor({})', 'Error: container is required'],
			},
		]);

		// A deeper heading stays in its scenario; a group heading ends it and opens nothing, so the
		// group's own text belongs to no scenario.
		expect(parseScenarios(GROUPED).get('1.2')).toContain('Runs in any browser.');
		expect(
			findScenarioLosses(GROUPED, GROUPED.replace('covers the animation', 'is animation')),
		).toEqual([]);
	});

	// deeper: some journeys have a section, and a table maps the rest.
	const journeys = [
		'# Testing Scenarios',
		'',
		'## J1-morning-review (MVP)',
		'1. Open `/home`.',
		'### Edge cases',
		'| Case | Result |',
		'| ---- | ------ |',
		'| Down | Banner |',
		'',
		'```sh',
		'## J9-not-a-heading',
		'```',
		'## J8 — High availability review',
		'1. Open `/ha`.',
		'',
		'## Journey map (J4-J8)',
		'| Journey | Feature |',
		'| ------- | ------- |',
		'| J4-capacity-review | `forecast` |',
		'| J8-ha-review | `topology` |',
	].join('\n');

	test('journey headings key their whole sections, and table rows outside them keep their ids', () => {
		const scenarios = parseScenarios(journeys);
		expect([...scenarios.keys()]).toEqual(['j1', 'j8', 'j4-capacity-review', 'j8-ha-review']);
		expect(scenarios.get('j1')).toBe(
			'morning-review (MVP) 1. Open `/home`. ### Edge cases | Case | Result | ' +
				'| ---- | ------ | | Down | Banner | ```sh ## J9-not-a-heading ```',
		);
	});

	test('a deleted, retitled or unmapped journey is a loss', () => {
		const start = journeys.indexOf('## J1-');
		const deleted = journeys.slice(0, start) + journeys.slice(journeys.indexOf('## J8 '));
		expect(findScenarioLosses(journeys, deleted)).toEqual([
			{ id: 'j1', kind: 'omitted', lostValues: ['/home'] },
		]);
		const retitled = journeys.replace('High availability', 'Failover');
		expect(findScenarioLosses(journeys, retitled)).toEqual([
			{ id: 'j8', kind: 'changed', lostValues: [] },
		]);
		const unmapped = journeys.replace('| J4-capacity-review | `forecast` |\n', '');
		expect(findScenarioLosses(journeys, unmapped)).toEqual([
			{ id: 'j4-capacity-review', kind: 'omitted', lostValues: ['forecast'] },
		]);
	});

	test('outside the sections, only rows that open with a journey are keyed', () => {
		const row = '| J4-capacity | `x` |';
		const table = ['| Term | Meaning |', '| ---- | ------- |', '| Seat | A user |', row];
		const text = [...table, '', '## J1-morning', 'Step.'].join('\n');
		expect([...parseScenarios(text).keys()]).toEqual(['j1', 'j4-capacity']);

		// A fence or a section between a row and a separator keeps them apart: the row is no header.
		const fenced = ['## J1-morning', '---', row, '```sh', 'x', '```', '| -- | -- |'].join('\n');
		expect([...parseScenarios(fenced).keys()]).toEqual(['j1', 'j4-capacity']);
		const parted = [row, '## J1-morning', 'Step.', '---', '| -- | -- |'].join('\n');
		expect([...parseScenarios(parted).keys()]).toEqual(['j1', 'j4-capacity']);
	});

	test('a table beside numbered headings is still not keyed', () => {
		const text = '## 1. A\n\nStep.\n\n## Notes\n\n| Id | Note |\n| -- | ---- |\n| X1 | y |\n';
		expect([...parseScenarios(text).keys()]).toEqual(['1']);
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
