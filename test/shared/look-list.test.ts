import { describe, expect, test } from 'bun:test';
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { lookListProblems } from '../../shared/src/runs/look-list-check.ts';
import { type LookList, parseLookList } from '../../shared/src/runs/look-list.ts';
import { testTempDir } from '../_helpers/temp.ts';

const PICTURE = '.aidd/reports/evidence/copy/phone.png';
const LOG = '.aidd/reports/evidence/copy/tests.log';
const RECORD = { id: 'copy-files', spec: 'Intro.\n\n1. It copies.\n2. It looks right.' };

const FULL = {
	built: ['Copying files'],
	criteria: [
		{ number: 1, record: 'copy-files', result: 'met', title: 'It copies' },
		{
			number: 2,
			pictures: [PICTURE],
			question: 'Does it look right on a phone?',
			record: 'copy-files',
			result: 'person',
			title: 'It looks right',
		},
	],
	findings: [{ detail: 'The name was cut off.', state: 'fixed', title: 'Long names' }],
	recordNotes: [],
	tests: [{ log: LOG, name: 'All tests', result: '1063 passed' }],
	verdict: 'It does what was asked.',
};

function listOf(value: unknown): LookList {
	const read = parseLookList(value);
	if (read.kind === 'faulty') throw new Error(read.problems.join('; '));
	return read.list;
}

async function project(): Promise<string> {
	const dir = await testTempDir('look-list');
	await mkdir(join(dir, '.aidd/reports/evidence/copy'), { recursive: true });
	await writeFile(join(dir, PICTURE), 'png');
	await writeFile(join(dir, LOG), 'ok');
	return dir;
}

async function problemsOf(
	value: unknown,
	points: string[] = [],
	records = [RECORD],
	changed: string[] = [],
) {
	const projectDir = await project();
	return lookListProblems(listOf(value), { changed, points, projectDir, records });
}

describe('the form of a look list', () => {
	test('is read whole, with nothing sent back in a first round', () => {
		expect(listOf(FULL)).toMatchObject({ answers: [], verdict: 'It does what was asked.' });
	});

	test.each([
		[
			'a person’s criterion without a question',
			{ criteria: [{ ...FULL.criteria[0], result: 'person' }] },
			'needs a question',
		],
		[
			'an unmet criterion without a reason',
			{ criteria: [{ ...FULL.criteria[0], result: 'not-met' }] },
			'needs a reason',
		],
		[
			'another result',
			{ criteria: [{ ...FULL.criteria[0], result: 'probably' }] },
			'criteria.0.result',
		],
		['no verdict', { verdict: ' ' }, 'verdict'],
		['nine things built', { built: Array.from({ length: 9 }, () => 'x') }, 'built'],
		['a field nobody knows', { landed: true }, 'landed'],
		['an answer that says neither', { answers: [{ id: 'p1' }] }, 'either what was changed'],
		[
			'an answer that says both',
			{ answers: [{ changed: 'a', evidence: [LOG], id: 'p1', reason: 'b' }] },
			'either what was changed',
		],
		[
			'a change that shows nothing',
			{ answers: [{ changed: 'a', id: 'p1' }] },
			'picture or log',
		],
	])('is faulty with %s', (_name, change, said) => {
		const read = parseLookList({ ...FULL, ...change });
		expect(read.kind === 'faulty' ? read.problems.join('; ') : 'a list').toContain(said);
	});

	test('is faulty when it is no object at all', () => {
		expect(parseLookList('done').kind).toBe('faulty');
	});
});

describe('what a look list has to cover', () => {
	test('is every criterion, with files that are there', async () => {
		expect(await problemsOf(FULL)).toEqual([]);
	});

	test('names a criterion that is missing, doubled or out of order', async () => {
		const [first, second] = FULL.criteria;
		const said = (given: string) => [
			`the criteria of copy-files are 1, 2, the list has ${given}`,
		];
		expect(await problemsOf({ ...FULL, criteria: [second] })).toEqual(said('2'));
		expect(await problemsOf({ ...FULL, criteria: [first, first, second] })).toEqual(
			said('1, 1, 2'),
		);
		expect(await problemsOf({ ...FULL, criteria: [second, first] })).toEqual(said('2, 1'));
	});

	test('follows a spec whose numbers start again', async () => {
		const spec = '1. One.\n\n## Later\n\n1. Two.';
		const [first] = FULL.criteria;
		const twice = { ...FULL, criteria: [first, first] };
		expect(await problemsOf(twice, [], [{ ...RECORD, spec }])).toEqual([]);
	});

	test('names a record left out, and one this work did not complete', async () => {
		const other = { id: 'move-files', spec: '1. It moves.' };
		expect(await problemsOf(FULL, [], [RECORD, other])).toEqual([
			'the criteria of move-files are 1, the list has none',
		]);
		expect(await problemsOf(FULL, [], [])).toEqual([
			'criteria of copy-files, which this work did not complete',
		]);
	});

	test('names a finding or a test that is there twice', async () => {
		const [finding] = FULL.findings;
		const [run] = FULL.tests;
		const twice = { ...FULL, findings: [finding, finding], tests: [run, run] };
		expect(await problemsOf(twice)).toEqual([
			'two findings are called "Long names"',
			'two tests are called "All tests"',
		]);
	});

	test('is the records in the order given, none split up', async () => {
		const other = { id: 'move-files', spec: '1. It moves.\n2. It stays.' };
		const [first, second] = FULL.criteria;
		const moved = [1, 2].map((number) => ({
			number,
			record: 'move-files',
			result: 'met',
			title: 'It moves',
		}));
		const problems = (criteria: unknown[]) =>
			problemsOf({ ...FULL, criteria }, [], [RECORD, other]);
		const refused = ['the records are not in the order given'];
		expect(await problems([first, second, ...moved])).toEqual([]);
		expect(await problems([...moved, first, second])).toEqual(refused);
		expect(await problems([first, moved[0], second, moved[1]])).toEqual(refused);
	});

	test('is every point sent back, once, and no other', async () => {
		const done = { changed: 'Wider.', evidence: [PICTURE] };
		const not = { reason: 'It is meant to be so.' };
		const answers = (...ids: string[]) => ({
			...FULL,
			answers: ids.map((id, index) => ({ id, ...(index === 0 ? done : not) })),
		});
		expect(await problemsOf(answers('p1', 'p2'), ['p1', 'p2'])).toEqual([]);
		expect(await problemsOf(answers('p1'), ['p1', 'p2'])).toEqual(['no answer to point p2']);
		expect(await problemsOf(answers('p1', 'p9'), ['p1'])).toEqual([
			'an answer to p9, which was not sent back',
		]);
		expect(await problemsOf(answers('p1', 'p1'), ['p1'])).toEqual([
			'more than one answer to point p1',
		]);
	});
});

describe('the other records the work changed', () => {
	const notes = (...ids: string[]) => ({
		...FULL,
		recordNotes: ids.map((record) => ({ record, why: 'It named the old way.' })),
	});

	test('each have one reason, and no other record has', async () => {
		const problems = (list: unknown, changed: string[]) =>
			problemsOf(list, [], [RECORD], changed);
		expect(await problems(notes('a', 'b'), ['a', 'b'])).toEqual([]);
		expect(await problems(notes('a'), ['a', 'b'])).toEqual(['no reason for the change to b']);
		expect(await problems(notes('a', 'c'), ['a'])).toEqual([
			'a reason for c, which this work did not change',
		]);
		expect(await problems(notes('a', 'a'), ['a'])).toEqual(['more than one reason for a']);
	});
});

describe('a file a look list names', () => {
	test('may be missing for a run of tests that kept no log', async () => {
		const tests = [{ name: 'Tests', result: '138 passed' }];
		expect(await problemsOf({ ...FULL, tests })).toEqual([]);
	});

	const named = (log: string) => ({ ...FULL, tests: [{ log, name: 'Tests', result: 'ok' }] });

	test.each([
		['is missing', '.aidd/reports/evidence/none.log', 'does not exist'],
		['is outside the evidence', '.aidd/project.json', 'is not in .aidd/reports/evidence'],
		[
			'climbs out of it',
			'.aidd/reports/evidence/../../project.json',
			'is not in .aidd/reports/evidence',
		],
		['is a folder', '.aidd/reports/evidence/copy', "can't be read as a file"],
	])('is refused when it %s', async (_name, path, said) => {
		const projectDir = await project();
		await writeFile(join(projectDir, '.aidd/project.json'), '{}');
		const scope = { changed: [], points: [], projectDir, records: [RECORD] };
		expect(await lookListProblems(listOf(named(path)), scope)).toEqual([`${path} ${said}`]);
	});

	test('is refused by its full path, even inside the evidence', async () => {
		const projectDir = await project();
		const path = join(projectDir, LOG);
		const scope = { changed: [], points: [], projectDir, records: [RECORD] };
		expect(await lookListProblems(listOf(named(path)), scope)).toEqual([
			`${path} is not written from the project root`,
		]);
	});

	test('is refused when a link takes it out of the evidence', async () => {
		const projectDir = await project();
		const outside = await testTempDir('look-list');
		await writeFile(join(outside, 'secret.log'), 'x');
		await symlink(outside, join(projectDir, '.aidd/reports/evidence/link'), 'junction');
		const path = '.aidd/reports/evidence/link/secret.log';
		const scope = { changed: [], points: [], projectDir, records: [RECORD] };
		expect(await lookListProblems(listOf(named(path)), scope)).toEqual([
			`${path} is not in .aidd/reports/evidence`,
		]);
	});

	test('is refused when the evidence folder itself lies outside the project', async () => {
		const projectDir = await project();
		const outside = join(await testTempDir('look-list'), 'evidence');
		const evidence = join(projectDir, '.aidd/reports/evidence');
		await rename(evidence, outside);
		await symlink(outside, evidence, 'junction');
		const scope = { changed: [], points: [], projectDir, records: [RECORD] };
		expect(await lookListProblems(listOf(named(LOG)), scope)).toEqual([
			`${PICTURE} is not in .aidd/reports/evidence`,
			`${LOG} is not in .aidd/reports/evidence`,
		]);
	});
});
