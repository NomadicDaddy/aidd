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
});
