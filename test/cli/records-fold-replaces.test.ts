import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runRecordsCommand } from '../../cli/src/commands/records.ts';
import { printJson } from '../../shared/src/metadata/json-format.ts';
import { projectState, readRecordText, recordsProject } from '../_helpers/records-project.ts';
import { testTempDir } from '../_helpers/temp.ts';

// remediation-20261229-fold-refuses-to-drop-the-owners-criteria, through the command itself: the
// check and the apply give the same refusal, and a refusal leaves every file as it was.

const FINDING = 'remediation-20261201-say-what-failed';
const CLOCK = new Date('2026-12-07T12:00:00.000Z');
const NEW = 'Verify a failed save names the note.';

const OWNER = [
	'The grid is the start page.',
	'',
	'1. Verify the grid lists every note:',
	'   - pinned notes first',
	'   - then the newest',
	'2. Verify a note opens in the editor, with the cursor at the end of its text.',
	'',
	'These hold on a phone too:',
	'',
	'3. Verify the grid has one column.',
].join('\n');

let spies: { mockRestore: () => void }[] = [];
afterEach(() => {
	for (const spy of spies) spy.mockRestore();
	spies = [];
});

interface Ran {
	code: number;
	out: string;
}

async function run(argv: string[]): Promise<Ran> {
	const lines: string[] = [];
	const capture = (...parts: unknown[]): void => void lines.push(parts.join(' '));
	spies = [
		spyOn(console, 'log').mockImplementation(capture),
		spyOn(console, 'error').mockImplementation(capture),
	];
	const code = await runRecordsCommand(argv, () => CLOCK);
	for (const spy of spies) spy.mockRestore();
	spies = [];
	return { code, out: lines.join('\n') };
}

interface Fold {
	argv: string[];
	project: string;
}

/** A project whose owner has the spec `owner`, and the fold that gives it `spec`. */
async function foldOf(spec: string, replaces: string[] = [], owner = OWNER): Promise<Fold> {
	const project = await recordsProject();
	const record = JSON.parse(await readRecordText(project, 'notes-grid')) as object;
	await writeFile(
		join(project, '.aidd', 'features', 'notes-grid', 'feature.json'),
		printJson({ ...record, spec: owner }),
	);
	const specFile = join(await testTempDir('aidd-fold-spec-'), 'spec.txt');
	await writeFile(specFile, spec);
	const argv = ['fold', '--project-dir', project, '--finding', FINDING, '--into', 'notes-grid'];
	argv.push('--spec-file', specFile, ...replaces.flatMap((value) => ['--replaces', value]));
	return { argv, project };
}

/** Check and apply a fold that must be refused; returns the refusal both printed. */
async function refused({ argv, project }: Fold): Promise<string> {
	const before = await projectState(project);
	const check = await run(argv);
	const apply = await run([...argv, '--apply']);
	expect(check.code).toBe(1);
	expect(check.out).toStartWith('REFUSED: ');
	expect(apply).toEqual(check);
	expect(await projectState(project)).toEqual(before);
	return check.out;
}

const countsIn = (out: string): string => /^ {2}(criteria: .*)$/mu.exec(out)?.[1] ?? '';

/** Check and apply a fold that must pass; returns its counts, the owner's spec and last note. */
async function folded({
	argv,
	project,
}: Fold): Promise<Record<'counts' | 'note' | 'spec', string>> {
	const check = await run(argv);
	expect(check.code).toBe(0);
	const flags = check.out.split('to apply, add: ')[1]?.split('\n')[0]?.split(' ') ?? [];
	const apply = await run([...argv, ...flags]);
	expect(apply.code).toBe(0);
	expect(countsIn(apply.out)).toBe(countsIn(check.out));
	const owner = JSON.parse(
		await readFile(join(project, '.aidd', 'features', 'notes-grid', 'feature.json'), 'utf8'),
	) as { notes: string[]; spec: string };
	return { counts: countsIn(check.out), note: owner.notes.at(-1) ?? '', spec: owner.spec };
}

describe('aidd records fold keeps the owner criteria', () => {
	test('only the new criteria: refused, naming each lost criterion and paragraph', async () => {
		const out = await refused(await foldOf(`4. ${NEW}`));
		expect(out).toContain("--spec-file takes the whole new text of notes-grid's spec");
		expect(out).toContain('  1. Verify the grid lists every note: - pinned notes first');
		expect(out).toContain('  2. Verify a note opens in the editor, with the cursor at the …');
		expect(out).toContain('  3. Verify the grid has one column.');
		expect(out).toContain('  text: The grid is the start page.');
		expect(out).toContain('  text: These hold on a phone too:');
	});

	test('the whole text with one more criterion folds and leaves a plain note', async () => {
		const spec = `${OWNER}\n4. ${NEW}`;
		const result = await folded(await foldOf(spec));
		expect(result.counts).toBe('criteria: 3 kept, 0 replaced, 1 added');
		expect(result.spec).toBe(spec);
		expect(result.note).toEndWith('.aidd/findings-ledger.jsonl.');
	});

	test('a byte-order mark in front of criterion 1 is not part of the text', async () => {
		const owner = '1. Verify the grid lists every note.';
		const spec = `${owner}\n2. ${NEW}`;
		const result = await folded(await foldOf(`\uFEFF${spec}`, [], owner));
		expect(result.counts).toBe('criteria: 1 kept, 0 replaced, 1 added');
		expect(result.spec).toBe(spec);
	});

	test('a renumbered and rewrapped text loses nothing', async () => {
		const spec = [
			'The grid is the',
			'start page.',
			`1. ${NEW}`,
			'2. Verify the grid lists every note:',
			'    - pinned notes',
			'      first',
			'    - then the newest',
			'3. Verify a note opens in the editor,',
			'with the cursor at the end of its text.',
			'',
			'These hold on a phone too:',
			'4.   Verify the grid has one column.',
		].join('\r\n');
		const result = await folded(await foldOf(spec));
		expect(result.counts).toBe('criteria: 3 kept, 0 replaced, 1 added');
	});

	test('a reworded criterion is refused until --replaces names its old number', async () => {
		const spec = OWNER.replace('has one column', 'has two columns');
		const out = await refused(await foldOf(spec));
		expect(out).toContain('  3. Verify the grid has one column.');
		expect(out).not.toContain('  2. ');
		const result = await folded(await foldOf(spec, ['3']));
		expect(result.counts).toBe(
			'criteria: 2 kept, 1 replaced, 1 added (a reworded one is in both)',
		);
		expect(result.note).toEndWith(
			'Changed or dropped on purpose, by the earlier numbering: criterion 3.',
		);
	});

	test('a number the owner lacks, or whose text is still there, is refused', async () => {
		const spec = `${OWNER}\n4. ${NEW}`;
		expect(await refused(await foldOf(spec, ['9']))).toContain('no criterion 9');
		expect(await refused(await foldOf(spec, ['2']))).toContain('criterion 2 is still in');
		expect(await refused(await foldOf(spec, ['text']))).toContain('criteria is still in');
		expect(await refused(await foldOf(spec, ['all']))).toContain('whole old text is still in');
	});

	test('a lost sub-point is a lost criterion', async () => {
		const out = await refused(await foldOf(OWNER.replace('   - then the newest\n', '')));
		expect(out).toContain('  1. Verify the grid lists every note:');
		expect(out).not.toContain('  3. ');
	});

	test('a lost paragraph between two criteria needs --replaces text', async () => {
		const spec = OWNER.replace('These hold on a phone too:\n\n', '');
		const out = await refused(await foldOf(spec));
		expect(out).toContain('  text: These hold on a phone too:');
		expect(out).not.toContain('start page');
		const result = await folded(await foldOf(spec, ['text']));
		expect(result.counts).toBe('criteria: 3 kept, 0 replaced, 0 added');
		expect(result.note).toEndWith('text around the criteria.');
	});

	test('--replaces all rewrites a numbered owner, and the note says so', async () => {
		const result = await folded(await foldOf(`1. ${NEW}`, ['all']));
		expect(result.counts).toBe(
			'criteria: 0 kept, 3 replaced, 1 added (a reworded one is in both)',
		);
		expect(result.note).toEndWith('The whole earlier spec was replaced (--replaces all).');
	});

	test('an owner without numbers is compared as a whole', async () => {
		const owner = 'The grid lists\nevery note.\n\nA note opens in the editor.';
		const whole = `The grid lists every note.\n\nA note opens in the editor.\n\n1. ${NEW}`;
		const kept = await folded(await foldOf(whole, [], owner));
		expect(kept.counts).toBe('criteria: the old spec had none, its text is kept; 1 added');
		const out = await refused(await foldOf(`1. ${NEW}`, [], owner));
		expect(out).toContain('  text: The grid lists every note.');
		expect(out).toContain('--replaces all');
		expect(await refused(await foldOf(`1. ${NEW}`, ['text'], owner))).toContain(
			'use --replaces all',
		);
		const replaced = await folded(await foldOf(`1. ${NEW}`, ['all'], owner));
		expect(replaced.counts).toContain('its text is replaced');
		expect(replaced.note).toEndWith('(--replaces all).');
	});

	test('a value that is no number, text or all is a usage error', async () => {
		const { argv, project } = await foldOf(OWNER, ['2,3']);
		const before = await projectState(project);
		const result = await run(argv);
		expect(result.code).toBe(2);
		expect(result.out).toContain('--replaces takes one criterion number, text or all, not 2,3');
		expect(await projectState(project)).toEqual(before);
	});
});
