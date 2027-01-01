import { describe, expect, test } from 'bun:test';

import { withScenarioNote } from '../../cli/src/orchestrator/run/scenario-catalog-changelog.ts';
import { putScenariosBack } from '../../cli/src/orchestrator/run/scenario-catalog-merge.ts';

// One undocumented change used to cost a run its whole catalogue, new scenarios included: 14 times
// in one project and 3 times in another (Room #129332). Only the lost scenario goes back now, and
// a version that can't be matched safely gives no merge, so the guard puts the whole file back.

const LIST = [
	'# Scenarios',
	'',
	'1. Verify `demo --help` names every flag and',
	'   exits 0.',
	'2. Verify the export writes one row.',
	'3. Verify the filter survives a reload.',
	'',
	'---',
	'',
	'Record results.',
	'',
].join('\n');

const SECTIONS = [
	'## Accounts',
	'',
	'### 1. Sign in',
	'',
	'1. Open the page.',
	'',
	'### 2. Sign out',
	'',
	'Press the button.',
	'',
	'## Reports',
	'',
	'### 3. Export',
	'',
	'Press Export.',
	'',
].join('\n');

const back = (before: string, after: string, ...ids: string[]): string | undefined =>
	putScenariosBack(before, after, new Set(ids));

describe('putting single scenarios back', () => {
	test('a changed scenario goes back, and a new and a documented one stay', () => {
		const rest = (text: string): string =>
			text
				.replace('writes one row', 'writes two rows')
				.replace('a reload.\n', 'a reload.\n4. Verify the import.\n');
		const after = rest(LIST).replace('names every flag and\n   exits 0', 'works');

		expect(back(LIST, after, '1')).toBe(rest(LIST));
	});

	test('a dropped scenario goes back to its place, the first and the last included', () => {
		const drop = (id: number): string =>
			LIST.replace(new RegExp(`^${id}\\. .*\\n(?: {3}.*\\n)*`, 'm'), '');
		for (const id of [1, 2, 3]) expect(back(LIST, drop(id), String(id))).toBe(LIST);
	});

	test('two dropped neighbours go back in their order', () => {
		const after = LIST.replace(/^2\. .*\n3\. .*\n/m, '');

		expect(back(LIST, after, '2', '3')).toBe(LIST);
	});

	test('a dropped section goes back under its own group heading, or not at all', () => {
		const noTwo = SECTIONS.replace(/### 2[^#]*/, '');
		const noThree = SECTIONS.replace(/### 3[^#]*/, '');

		expect(back(SECTIONS, noTwo, '2')).toBe(SECTIONS);
		expect(back(SECTIONS, noThree, '3')).toBeUndefined();
	});

	test('a table row goes back, and the Windows line endings of the run stay', () => {
		const table = '| Id | Does |\n| --- | --- |\n| S1 | Starts |\n| S2 | Finds |\n';
		const after = `${table.replace('Finds', 'Looks')}| S3 | Stops |\n`.replaceAll('\n', '\r\n');

		expect(back(table, after, 's2')).toBe(`${table}| S3 | Stops |\n`.replaceAll('\n', '\r\n'));
	});

	test('a row never goes back beside a neighbour whose name stands there twice', () => {
		const rows = [
			'| Os | Check |',
			'| --- | --- |',
			'| win | One |',
			'| win | Two |',
			'| mac | Three |',
		];
		const text = `${rows.join('\n')}\n`;

		expect(back(text, text.replace('| mac | Three |\n', ''), 'mac')).toBeUndefined();
	});

	test('details after a blank line, or code under an item, are never torn from it', () => {
		const details = '2. Verify the export:\n\n   - with a header\n   - without one\n\n';
		const code = '2. Run this:\n```bash\n# strict\ndemo --strict\n```\n';
		for (const two of [details, code]) {
			const before = `1. Verify sign-in.\n${two}3. Verify the filter.\n`;
			const edited = before.replace('2. ', '2. Now ');

			expect(back(before, before.replace(two, ''), '2')).toBeUndefined();
			expect(back(before, edited.replace(/without one|--strict/, 'x'), '2')).toBeUndefined();
			expect(back(before, edited, '2')).toBe(before);
		}
	});

	test('a dropped scenario lands after the details its neighbour has now, or not at all', () => {
		const before = '1. Verify sign-in.\n2. Verify the export.\n3. Verify the filter.\n';
		const one = '1. Verify sign-in.\n\n   - by mail\n\n';
		const three = '3. Verify the filter.\n';

		expect(back(before, one + three, '2')).toBe(`${one}2. Verify the export.\n${three}`);
		expect(back(before, one, '2', '3')).toBeUndefined();
	});

	test('a row never goes back under other columns', () => {
		const table =
			'| Id | Does | Result |\n| --- | --- | --- |\n| S1 | Starts | ok |\n| S2 | Finds | ok |\n';
		const wider = table
			.replace('Id |', 'Id | On |')
			.replace('--- |', '--- | --- |')
			.replace('S1 |', 'S1 | mac |')
			.replace('S2 |', 'S2 | mac |');

		expect(back(table, wider, 's1', 's2')).toBeUndefined();
		expect(back(table, wider.replace(/\| S2 .*\n/, ''), 's2')).toBeUndefined();
	});

	test('a renumbered catalogue gives no merge', () => {
		const first = LIST.replace('3. ', '4. ').replace('2. ', '3. ').replace('1. ', '2. ');
		const inserted = first.replace('2. ', '1. Verify the new start page.\n2. ');

		expect(back(LIST, inserted, '1', '2', '3')).toBeUndefined();
	});

	test('a number used twice, and a catalogue with no scenario left, give no merge', () => {
		const twice = LIST.replace('one row', 'two rows').replace('3. ', '2. ');

		expect(back(LIST, twice, '2', '3')).toBeUndefined();
		expect(back(LIST, '# Scenarios\n', '1', '2', '3')).toBeUndefined();
	});
});

describe('the note in the changelog entry', () => {
	const old = '## [1] - Before\n\nScenario work.\n';

	test('it ends the entry that writes about scenarios, and no other', () => {
		const entry = '## [2] - Now\n\n- Corrected scenario 2.\n';
		const other = '## [3] - Later\n\n- Fixed a typo.\n';

		expect(withScenarioNote(old, `${other}\n${entry}\n${old}`, 'Taken back.')).toBe(
			`${other}\n${entry}\nTaken back.\n\n${old}`,
		);
	});

	test('it adds nothing when the run wrote nothing about scenarios', () => {
		expect(withScenarioNote(old, `## [2]\n\n- Fixed a typo.\n\n${old}`, 'x')).toBeUndefined();
		expect(withScenarioNote(old, old, 'x')).toBeUndefined();
	});
});
