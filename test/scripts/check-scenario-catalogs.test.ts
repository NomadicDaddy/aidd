import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	checkCatalogue,
	headingIds,
	runCheckScenarioCatalogs,
} from '../../scripts/check-scenario-catalogs.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

// Morticia #73398: the fleet check before 3.9.42 counted parsed items per catalogue and never
// compared them with the catalogue's scenario headings, so wopr-decryptor's 58 scenarios parsing
// to 25 step ids passed it.
describe('fleet scenario catalogue check', () => {
	test('finds scenario headings in each shape, outside fences only', () => {
		const text = [
			'## 1. Readiness',
			'#### Scenario 1.2: Missing container',
			'### Test 4 - Retry',
			'## J21 — Integrity review',
			'### Group 2: Animation',
			'```sh',
			'# 9. not a heading',
			'```',
		].join('\n');

		expect(headingIds(text)).toEqual(['1', '1.2', '4', 'j21']);
	});

	// Roger #107682: a three-backtick line inside a four-backtick block neither closes it nor
	// flips the checker out of step, so the example heading stays out and the real one after counts.
	test('a shorter fence inside a longer one does not close it', () => {
		const text = [
			'## 1. Real',
			'````md',
			'```sh',
			'## 7. example heading',
			'```',
			'````',
			'## 2. Also real',
		].join('\n');

		expect(headingIds(text)).toEqual(['1', '2']);
	});

	test('names headings the guard does not key, and keyed ids no heading carries', () => {
		// A shape the parser reads (`Scenario 1.2:`) agrees with its headings.
		const keyed = '#### Scenario 1.1: A\n\n1. Step.\n\n#### Scenario 1.2: B\n\n1. Step.\n';
		expect(checkCatalogue('keyed.md', keyed)).toEqual({
			missed: [],
			parsed: 2,
			path: 'keyed.md',
			unexpected: [],
		});

		// A shape it does not read falls back to the steps, and the check says so.
		const missed = '### Test 3 - A\n\n1. Step.\n2. Step.\n\n### Test 4 - B\n\n1. Step.\n';
		expect(checkCatalogue('missed.md', missed)).toEqual({
			missed: ['3', '4'],
			parsed: 2,
			path: 'missed.md',
			unexpected: ['1', '2'],
		});
	});

	test('accepts ids that only a table outside the sections carries, and nothing looser', () => {
		const table = '| Journey | Feature |\n| --- | --- |\n| J4-capacity | `x` |\n';
		const mixed = `## J1-morning\n\n1. Step.\n\n## Map\n\n${table}`;
		expect(checkCatalogue('mixed.md', mixed)).toEqual({
			missed: [],
			parsed: 2,
			path: 'mixed.md',
			unexpected: [],
		});

		// A heading the guard does not key is still named beside the table.
		const unread = `### Test 3 - A\n\nText.\n\n## J1-morning\n\nText.\n\n## Map\n\n${table}`;
		expect(checkCatalogue('unread.md', unread)).toMatchObject({
			missed: ['3'],
			unexpected: [],
		});

		// Roger #114023: without a journey heading tables are not keyed, so such an id is reported.
		const numbered = `### Test 3 - A\n\nText.\n\n### Map\n\n${table}`;
		expect(checkCatalogue('numbered.md', numbered)).toMatchObject({
			missed: ['3'],
			unexpected: ['j4-capacity'],
		});
		// A row with no separator above it is not a table's data row.
		const loose = '## J1-morning\n\nText.\n\n## Map\n\n| J4-capacity | `x` |\n';
		expect(checkCatalogue('loose.md', loose)).toMatchObject({ unexpected: ['j4-capacity'] });

		// A row inside a scenario's own section is not a scenario, so keying by it is reported.
		const inside = `### Test 3 - A\n\n${table}`;
		expect(checkCatalogue('inside.md', inside)).toMatchObject({
			missed: ['3'],
			unexpected: ['j4-capacity'],
		});
	});

	test('the gate passes an agreeing fleet, fails a disagreeing one, and fails on nothing found', async () => {
		const root = mkdtempSync(join(tmpdir(), 'scenario-catalogs-'));
		try {
			expect(runCheckScenarioCatalogs(root)).toBe(1);

			const write = (app: string, text: string) => {
				mkdirSync(join(root, app, '.aidd'), { recursive: true });
				writeFileSync(join(root, app, '.aidd', 'testing-scenarios.md'), text);
			};
			write('items', '# Scenarios\n\n1. A.\n2. B.\n');
			write('wopr', '#### Scenario 1.1: A\n\n1. Step.\n\n#### Scenario 1.2: B\n\n1. Step.\n');
			expect(runCheckScenarioCatalogs(root)).toBe(0);

			write('tests', '### Test 3 - A\n\n1. Step.\n');
			expect(runCheckScenarioCatalogs(root)).toBe(1);
		} finally {
			await removeTempTree(root);
		}
	});

	test('a catalogue of numbered items with no scenario headings is not compared', () => {
		expect(checkCatalogue('items.md', '# Scenarios\n\n1. A.\n2. B.\n')).toEqual({
			missed: [],
			parsed: 2,
			path: 'items.md',
			unexpected: [],
		});
	});
});
