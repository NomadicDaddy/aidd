import { describe, expect, test } from 'bun:test';

import { optionalFrontmatterStrings } from '../../shared/src/markdown/frontmatter.ts';

// A caller can tell a body with no frontmatter from one whose frontmatter block can't be read
// (diary-frontmatter-parse-failure-is-reported).
describe('optionalFrontmatterStrings', () => {
	test('a body without frontmatter has no values', () => {
		expect(optionalFrontmatterStrings('# Title\n\nBody.')).toEqual({ values: {} });
	});

	test('a first line that only starts with dashes is not a frontmatter delimiter', () => {
		expect(optionalFrontmatterStrings('----\n# Title\n')).toEqual({ values: {} });
		expect(optionalFrontmatterStrings('--- not yaml\n# Title\n')).toEqual({ values: {} });
	});

	test('a readable block gives its string values', () => {
		expect(optionalFrontmatterStrings("---\ntitle: 'X'\ncount: 3\n---\n\nBody.")).toEqual({
			values: { title: 'X' },
		});
	});

	test('a block that does not parse, is not closed, or is not a mapping is an error', () => {
		for (const block of [
			"---\nsummary: 'it\\'s'\n---\n",
			"---\ntitle: 'X'\n",
			'---\n- a\n---\n',
		]) {
			expect(optionalFrontmatterStrings(block)).toEqual({ error: expect.any(String) });
		}
	});
});
