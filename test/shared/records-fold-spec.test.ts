import { describe, expect, test } from 'bun:test';

import { checkFoldedSpec } from '../../shared/src/metadata/records/fold-spec.ts';
import { specParts } from '../../shared/src/metadata/records/spec-parts.ts';

const check = (before: string, after: string, replaces: ('all' | 'text' | number)[] = []) =>
	checkFoldedSpec('owner', before, after, replaces);

describe('specParts', () => {
	test('a criterion holds its following lines and indented blocks after a blank line', () => {
		const spec =
			'Intro.\n1. One\nmore of one\n\n   still one\n   1. sub-point\n2) Two\n\nOutro.';
		expect(specParts(spec)).toEqual({
			criteria: [
				{ number: 1, text: 'One\nmore of one\n   still one\n   1. sub-point' },
				{ number: 2, text: 'Two' },
			],
			paragraphs: ['Intro.', 'Outro.'],
		});
	});

	test('a heading ends a criterion, and a decimal number starts none', () => {
		expect(specParts('1. One\n## Limits\n1.5 seconds at most')).toEqual({
			criteria: [{ number: 1, text: 'One' }],
			paragraphs: ['## Limits\n1.5 seconds at most'],
		});
	});

	test('numbers and blank lines in a code block split nothing; an unclosed fence is text', () => {
		const block = '```\n1. not a criterion\n\n2. nor this\n```';
		expect(specParts(`1. One\n${block}\n2. Two`).criteria).toEqual([
			{ number: 1, text: `One\n${block}` },
			{ number: 2, text: 'Two' },
		]);
		expect(specParts('1. One\n```\n2. Two').criteria).toHaveLength(2);
	});
});

describe('checkFoldedSpec with a number that several criteria share', () => {
	const before = '1. Alpha.\n2. Beta.\n\nCOVERAGE AUDIT\n\n1. Gamma.\n2. Delta.';
	const after = '2. Beta.\n\nCOVERAGE AUDIT\n\n2. Delta.';

	test('naming it once does not drop two criteria', () => {
		expect(() => check(before, after, [1])).toThrow(
			/ {2}1\. Alpha\.\n {2}1\. Gamma\.\n.*once for each/u,
		);
		expect(check(before, after, [1, 1]).note).toContain('criteria 1, 1.');
	});

	test('naming it more often than criteria are lost is refused', () => {
		expect(() => check(before, `1. Gamma.\n${after}`, [1, 1])).toThrow(/but only 1/u);
		expect(check(before, `1. Gamma.\n${after}`, [1]).summary).toBe(
			'criteria: 3 kept, 1 replaced, 0 added',
		);
	});
});

describe('checkFoldedSpec compares wording', () => {
	test('a longer criterion is a changed one', () => {
		expect(() => check('1. Verify x.', '1. Verify x. Not on phones.')).toThrow(/1\. Verify x/u);
	});

	test('an unnumbered owner must stand in the new text on word boundaries', () => {
		expect(check('Show (a|b) in $x [y].', '1. Show (a|b)\nin $x [y].').summary).toContain(
			'kept',
		);
		expect(() => check('Show the grid', '1. Show the gridlines')).toThrow(/as a whole/u);
	});

	test('an owner without any text has nothing to lose', () => {
		expect(check('', '1. Verify x.').summary).toContain('1 added');
	});

	test('all stands alone', () => {
		expect(() => check('1. A.', '1. B.', ['all', 1])).toThrow(/already covers/u);
	});
});
