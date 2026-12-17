import { describe, expect, test } from 'bun:test';

import { describeChange } from '../../shared/src/metadata/records/value-diff.ts';

// records-check-only-shows-values-and-pins-time criterion 1: the check prints every changed
// field with its whole new value, so a reviewer reads exactly what --apply writes.

const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, '\t')}\n`);
const text = (value: unknown): string => `${JSON.stringify(value, null, '\t')}\n`;

describe('describeChange', () => {
	test('a changed record prints each changed field whole, and removed fields by name', () => {
		const before = { id: 'a', notes: ['one'], spec: '1. Verify x.', summary: 's', title: 'A' };
		const after = { id: 'a', notes: ['one', 'two'], spec: '1. Verify y.', title: 'A' };
		expect(
			describeChange({ after: text(after), before: json(before), path: 'f.json' }),
		).toEqual(['notes = ["one","two"]', 'spec = "1. Verify y."', 'removed summary']);
	});

	test('an edited old note and an appended one print the whole new array', () => {
		const before = { notes: ['one', 'two'] };
		const after = { notes: ['one, edited', 'two', 'three'] };
		expect(
			describeChange({ after: text(after), before: json(before), path: 'f.json' }),
		).toEqual(['notes = ["one, edited","two","three"]']);
	});

	test('a control character in a value prints escaped', () => {
		const change = { after: text({ notes: ['a\u001bb'] }), before: json({}), path: 'f.json' };
		expect(describeChange(change)).toEqual(['notes = ["a\\u001bb"]']);
	});

	test('a created record prints every field, and a removed file says so', () => {
		const created = { after: text({ id: 'n', title: 'N' }), before: null, path: 'f.json' };
		expect(describeChange(created)).toEqual(['created', 'id = "n"', 'title = "N"']);
		expect(describeChange({ after: null, before: json({ id: 'n' }), path: 'f.json' })).toEqual([
			'removed',
		]);
	});

	test('a roadmap change prints the one mapping, not the whole features map', () => {
		const before = { features: { a: { milestone: 'MVP' }, b: { milestone: 'MVP' } } };
		const after = { features: { a: { milestone: 'MVP' }, c: { milestone: 'v0.2' } } };
		const change = { after: text(after), before: json(before), path: 'roadmap.json' };
		expect(describeChange(change)).toEqual([
			'features.c = {"milestone":"v0.2"}',
			'removed features.b',
		]);
	});

	test('a ledger whose old bytes are a prefix prints only the appended lines', () => {
		const before = Buffer.from('{"a":1}\n');
		const change = { after: '{"a":1}\n{"b":2}\n', before, path: 'findings-ledger.jsonl' };
		expect(describeChange(change)).toEqual(['+ {"b":2}']);
	});

	test('a ledger with an earlier line changed prints its whole new content, never appends', () => {
		const before = Buffer.from('{"a":1}\n');
		const change = { after: '{"a":9}\n{"b":2}\n', before, path: 'findings-ledger.jsonl' };
		expect(describeChange(change)).toEqual([
			'changed, whole new content:',
			'{"a":9}',
			'{"b":2}',
		]);
	});

	test('a ledger with no final newline is not an append: the joined line would hide', () => {
		const change = {
			after: '{"id":1}{"id":2}\n',
			before: Buffer.from('{"id":1}'),
			path: 'findings-ledger.jsonl',
		};
		expect(describeChange(change)).toEqual(['changed, whole new content:', '{"id":1}{"id":2}']);
	});

	test('a removed own key named like an Object.prototype member is still listed', () => {
		const before = { constructor: 'x', id: 'a', toString: 'y' };
		const change = { after: text({ id: 'a' }), before: json(before), path: 'f.json' };
		expect(describeChange(change)).toEqual(['removed constructor', 'removed toString']);
	});

	test('an added key that shares an inherited name prints whole, an empty object included', () => {
		const before = Buffer.from('{"id":"a"}\n');
		const added = { after: '{"constructor":{},"id":"a"}\n', before, path: 'f.json' };
		expect(describeChange(added)).toEqual(['constructor = {}']);
		const proto = { after: '{"__proto__":{"a":1},"id":"a"}\n', before, path: 'f.json' };
		expect(describeChange(proto)).toEqual(['__proto__ = {"a":1}']);
	});

	test('a dotted key and a nested path print as different paths', () => {
		const before = { m: { '3': { '11': 'old' }, '3.11': 'old' } };
		const after = { m: { '3': { '11': 'new' }, '3.11': 'new' } };
		const change = { after: text(after), before: json(before), path: 'roadmap.json' };
		expect(describeChange(change)).toEqual(['m.3.11 = "new"', 'm["3.11"] = "new"']);
	});

	test('a key with a control character prints quoted and escaped in its path', () => {
		const change = { after: text({ 'a\u001bb': 1 }), before: json({}), path: 'f.json' };
		expect(describeChange(change)).toEqual(['["a\\u001bb"] = 1']);
	});

	test('a change to key order or formatting only says so instead of printing nothing', () => {
		const reordered = {
			after: '{"b":2,"a":1}\n',
			before: Buffer.from('{"a":1,"b":2}\n'),
			path: 'f.json',
		};
		expect(describeChange(reordered)).toEqual([
			'no value changed; formatting or key order differs',
		]);
		const respaced = {
			after: '{ "a": 1 }\n',
			before: Buffer.from('{"a":1}\n'),
			path: 'f.json',
		};
		expect(describeChange(respaced)).toEqual([
			'no value changed; formatting or key order differs',
		]);
	});
});
