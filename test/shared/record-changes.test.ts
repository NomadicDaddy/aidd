import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	readRecordTexts,
	recordTextsWith,
	writeRecordTexts,
} from '../../shared/src/runs/held-record-texts.ts';
import { recordChanges } from '../../shared/src/runs/record-changes.ts';
import { testTempDir } from '../_helpers/temp.ts';

const RUN = 'run_1';
const NONE = { held: new Set<string>(), titles: new Map<string, string>() };

function pathOf(id: string): string {
	return `features/${id}/feature.json`;
}

function text(fields: Record<string, unknown> | undefined): null | string {
	return fields === undefined ? null : JSON.stringify(fields);
}

function changed(before?: Record<string, unknown>, after?: Record<string, unknown>) {
	return { after: text(after), before: text(before) };
}

describe('what held work changed in the records', () => {
	test('is every field with its old and new text, by record', () => {
		const before = { priority: 2, spec: '1. Old.', title: 'Copy', updatedAt: 'a' };
		const after = { priority: 1, spec: '1. New.', title: 'Copy', updatedAt: 'b' };
		const texts = {
			[pathOf('b')]: changed(before, after),
			[pathOf('a')]: changed({ title: 'Move' }, { labels: ['x'], title: 'Move' }),
			[pathOf('c')]: changed({ title: 'Same', updatedAt: 'a' }, { title: 'Same' }),
		};
		expect(recordChanges(texts, NONE)).toEqual([
			{
				fields: [{ after: '[\n\t"x"\n]', before: '', field: 'labels' }],
				kind: 'changed',
				record: 'a',
				title: 'Move',
			},
			{
				fields: [
					{ after: '1', before: '2', field: 'priority' },
					{ after: '1. New.', before: '1. Old.', field: 'spec' },
				],
				kind: 'changed',
				record: 'b',
				title: 'Copy',
			},
		]);
	});

	test('leaves out what completing a record set, but not a changed criterion', () => {
		const before = { spec: '1. Old.', status: 'in_progress', title: 'Copy' };
		const done = { ...before, completedAt: 'now', passes: true, status: 'completed' };
		const held = { ...NONE, held: new Set(['a']) };
		expect(recordChanges({ [pathOf('a')]: changed(before, done) }, held)).toEqual([]);
		const texts = { [pathOf('a')]: changed(before, { ...done, spec: '1. New.' }) };
		expect(recordChanges(texts, held)[0]?.fields).toEqual([
			{ after: '1. New.', before: '1. Old.', field: 'spec' },
		]);
	});

	test('names a new and a removed record without their fields', () => {
		const texts = {
			[pathOf('a')]: changed(undefined, { title: 'Later' }),
			[pathOf('b')]: changed({ title: 'Gone' }),
		};
		expect(recordChanges(texts, NONE)).toEqual([
			{ fields: [], kind: 'new', record: 'a', title: 'Later' },
			{ fields: [], kind: 'removed', record: 'b', title: 'Gone' },
		]);
	});

	test('tells a move to another milestone, and a change to the milestones', () => {
		const before = { features: { a: { milestone: 'v1.0' } }, milestones: { 'v1.0': {} } };
		const after = {
			features: { a: { milestone: 'v1.1' } },
			milestones: { 'v1.0': {}, 'v1.1': {} },
		};
		const known = { ...NONE, titles: new Map([['a', 'Copy']]) };
		const [moved, roadmap, ...rest] = recordChanges(
			{ 'roadmap.json': changed(before, after) },
			known,
		);
		expect(moved).toEqual({
			fields: [{ after: 'v1.1', before: 'v1.0', field: 'milestone' }],
			kind: 'changed',
			record: 'a',
			title: 'Copy',
		});
		expect(roadmap).toMatchObject({
			fields: [{ field: 'milestones' }],
			record: 'roadmap.json',
		});
		expect(rest).toEqual([]);
	});
});

describe('a record whose own file stays as it was', () => {
	const entry = { features: { a: { milestone: 'v1.0' } } };
	const roadmap = (before: object, after: object) => ({
		'roadmap.json': changed({ ...before }, { ...after }),
	});

	test('is told when it was given a place in the roadmap, or lost it', () => {
		const field = 'milestone';
		expect(recordChanges(roadmap({ features: {} }, entry), NONE)).toEqual([
			{
				fields: [{ after: 'v1.0', before: '', field }],
				kind: 'changed',
				record: 'a',
				title: 'a',
			},
		]);
		expect(recordChanges(roadmap(entry, { features: {} }), NONE)[0]?.fields).toEqual([
			{ after: '', before: 'v1.0', field },
		]);
	});

	test('is not told when it was added and removed again', () => {
		expect(recordChanges({ [pathOf('a')]: changed() }, NONE)).toEqual([]);
	});

	test('names a field once when the roadmap repeats it', () => {
		const texts = {
			...roadmap({ features: { a: {} } }, { features: { a: { dependencies: ['b'] } } }),
			[pathOf('a')]: changed({ title: 'A' }, { dependencies: ['b'], title: 'A' }),
		};
		expect(recordChanges(texts, NONE)[0]?.fields.map(({ field }) => field)).toEqual([
			'dependencies',
		]);
	});

	test('is compared as a whole when it is not JSON', () => {
		const texts = { [pathOf('a')]: { after: '{"title":"A"}', before: '{ torn' } };
		expect(recordChanges(texts, NONE)[0]).toMatchObject({
			fields: [
				{ after: 'A', before: '', field: 'title' },
				{ after: '', before: '{ torn', field: 'whole file' },
			],
			kind: 'changed',
			title: 'A',
		});
	});

	test('comes with its place when it is new', () => {
		const texts = {
			...roadmap({ features: {} }, entry),
			[pathOf('a')]: changed(undefined, { title: 'Later' }),
		};
		expect(recordChanges(texts, NONE)).toEqual([
			{ fields: [], kind: 'new', record: 'a', title: 'Later' },
		]);
	});
});

describe('the kept texts', () => {
	const keep = async (dir: string, files: Parameters<typeof recordTextsWith>[2]) => {
		const texts = await recordTextsWith(dir, RUN, files);
		if (texts !== undefined) await writeRecordTexts(dir, RUN, texts);
	};
	const file = (path: string, before: null | string, after: null | string) => ({
		canonical: before === null ? null : Buffer.from(before),
		content: after === null ? null : Buffer.from(after),
		path,
	});

	test('keep the first text from before and the last from after', async () => {
		const dir = await testTempDir('record-texts');
		expect(await readRecordTexts(dir, RUN)).toEqual({});
		await keep(dir, [
			file(pathOf('a'), 'first', 'second'),
			file(pathOf('b'), null, 'new'),
			file('project.md', 'x', 'y'),
		]);
		await keep(dir, [
			file(pathOf('a'), 'parked', 'third'),
			file(pathOf('b'), 'new', null),
			file('roadmap.json', '{}', '{ }'),
		]);
		expect(await readRecordTexts(dir, RUN)).toEqual({
			[pathOf('a')]: { after: 'third', before: 'first' },
			[pathOf('b')]: { after: null, before: null },
			'roadmap.json': { after: '{ }', before: '{}' },
		});
	});

	test('are not started anew when they cannot be read', async () => {
		const dir = await testTempDir('record-texts');
		await keep(dir, [file(pathOf('a'), 'first', 'second')]);
		const kept = join(dir, '.aidd/reports/evidence/runs', RUN, 'look/records.json');
		await writeFile(kept, '{');
		const again = keep(dir, [file(pathOf('a'), 'parked', 'third')]);
		await expect(again).rejects.toThrow();
	});
});
