import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { findBareMentions } from '../../scripts/lib/release/mentions.ts';
import { runReleaseNotes } from '../../scripts/release-notes.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A bare @name in a GitHub release body mentions that account
// (remediation-20261215-release-notes-no-bare-mentions). The notes are refused before they are
// written, over the whole retained changelog, with Summon's text-node rule.

function mentionsIn(markdown: string): string[] {
	return findBareMentions(markdown).map((found) => found.mention);
}

describe('bare mentions in prose are found', () => {
	test('link text is prose', () => {
		expect(mentionsIn('- see [@foo](https://example.com)\n')).toEqual(['@foo']);
	});

	test('an unclosed backtick cannot pair across a paragraph break and hide a mention', () => {
		const markdown = 'A stray ` backtick here.\n\nThen @later, and a closing ` one.\n';
		expect(mentionsIn(markdown)).toEqual(['@later']);
	});

	test('a character reference renders as a mention, so it is one', () => {
		expect(mentionsIn('Thanks &#64;foo.\n')).toEqual(['@foo']);
	});
});

describe('code, email addresses and paths are left alone', () => {
	const exempt: [string, string][] = [
		['an inline span', 'Bumped `@tanstack/react-query` 5.108.7.\n'],
		['a double-backtick span holding a backtick', 'Ran ``@foo ` bar`` once.\n'],
		['a backtick fence', '```\n@foo\n```\n'],
		['a tilde fence', '~~~\n@foo\n~~~\n'],
		['a fence inside a blockquote', '> quoted:\n>\n> ```\n> @foo\n> ```\n'],
		['a fence indented inside a list item', '- item:\n\n  ```\n  @foo\n  ```\n'],
		['an email address', 'Write to someone@example.com.\n'],
		['a path', 'Served from /@x/thing.\n'],
		['an npm URL', 'See https://www.npmjs.com/package/@tanstack/react-query.\n'],
		['an npm autolink', 'See <https://www.npmjs.com/package/@hono/node-server>.\n'],
	];
	for (const [name, markdown] of exempt) {
		test(name, () => {
			expect(mentionsIn(markdown)).toEqual([]);
		});
	}
});

test('a heading-shaped line inside a fence does not own a later finding', () => {
	const markdown = [
		'## [2.0.0] - 2026-12-01',
		'',
		'```',
		'## [9.9.9] - fake',
		'```',
		'',
		'- thanks @someone',
		'',
	].join('\n');
	expect(findBareMentions(markdown)).toEqual([
		{ heading: '[2.0.0]', line: 7, mention: '@someone' },
	]);
});

test("aidd's own changelog carries no bare mention", async () => {
	const changelog = await readFile(resolve(import.meta.dir, '../../docs/CHANGELOG.md'), 'utf8');
	expect(findBareMentions(changelog)).toEqual([]);
});

describe('the release step refuses notes that would mention someone', () => {
	// The mention sits in an entry older than the --since floor: the notes' range leaves it out,
	// but it is retained changelog text and is still checked.
	const CHANGELOG = [
		'# Changelog',
		'',
		'## [9.1.0] - 2026-12-01',
		'',
		'- clean fix',
		'',
		'## [9.0.0] - 2026-11-01',
		'',
		'- the last published release',
		'',
		'## [8.9.0] - 2026-10-01',
		'',
		'- bumped @tanstack/react-query',
		'',
	].join('\n');

	let root = '';
	afterEach(async () => {
		if (root) await removeTempTree(root);
		root = '';
	});

	async function project(): Promise<string> {
		root = await testTempDir('release-notes-mentions-');
		await writeFile(join(root, 'VERSION'), '9.1.0\n');
		await writeFile(join(root, 'package.json'), JSON.stringify({ version: '9.1.0' }));
		await Bun.write(join(root, 'docs', 'CHANGELOG.md'), CHANGELOG);
		return root;
	}

	test('an older retained entry is reported with its heading and line, and no notes are written', async () => {
		const dir = await project();
		const errors = spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			expect(await runReleaseNotes(dir, false, 'v9.0.0')).toBe(1);
			const printed = errors.mock.calls.map((call) => String(call[0]));
			expect(printed).toEqual([
				'[FAIL] release notes carry bare @mentions; put each in a code span:',
				'- @tanstack under [8.9.0] (docs/CHANGELOG.md line 13)',
			]);
		} finally {
			errors.mockRestore();
		}
		expect(existsSync(join(dir, 'dist', 'release', 'release-notes.md'))).toBe(false);
	});

	test('a heading-shaped line in a fence is not a boundary, so the notes stay as written', async () => {
		// Roger #100038: with raw-line boundaries the notes started inside this fence, dropped its
		// opener and turned the fenced @inside into prose that the whole-changelog check never saw.
		const fenced = [
			'# Changelog',
			'',
			'## [Unreleased]',
			'',
			'- an example of the heading format:',
			'',
			'```',
			'## [9.1.0] - fake',
			'thanks @inside',
			'```',
			'',
			CHANGELOG.slice(CHANGELOG.indexOf('## [9.1.0]')).replace(
				'- bumped @tanstack',
				'- bumped',
			),
		].join('\n');
		const dir = await project();
		await Bun.write(join(dir, 'docs', 'CHANGELOG.md'), fenced);
		const logs = spyOn(console, 'log').mockImplementation(() => undefined);
		try {
			expect(await runReleaseNotes(dir)).toBe(0);
			expect(await runReleaseNotes(dir, true)).toBe(0);
		} finally {
			logs.mockRestore();
		}
		const notes = await readFile(join(dir, 'dist', 'release', 'release-notes.md'), 'utf8');
		expect(notes).toBe('# aidd v9.1.0\n\n## [9.1.0] - 2026-12-01\n\n- clean fix\n');
	});

	test('--check reads the newest version from parsed headings, not a fenced newer one', async () => {
		// Morticia #100043: parity now shares the parsed boundaries, so a fence quoting a newer
		// heading above the real one no longer makes VERSION and package.json look stale.
		const fenced = [
			'# Changelog',
			'',
			'## [Unreleased]',
			'',
			'```',
			'## [9.9.9] - a newer heading, quoted',
			'```',
			'',
			CHANGELOG.slice(CHANGELOG.indexOf('## [9.1.0]')),
		].join('\n');
		const dir = await project();
		await Bun.write(join(dir, 'docs', 'CHANGELOG.md'), fenced);
		const logs = spyOn(console, 'log').mockImplementation(() => undefined);
		try {
			expect(await runReleaseNotes(dir, true)).toBe(0);
			expect(logs.mock.calls.map((call) => String(call[0]))).toEqual([
				'[OK] release version parity -- VERSION, package.json, and CHANGELOG agree on 9.1.0',
			]);
		} finally {
			logs.mockRestore();
		}
	});

	test('--check stays parity-only (#75689)', async () => {
		const dir = await project();
		const logs = spyOn(console, 'log').mockImplementation(() => undefined);
		try {
			expect(await runReleaseNotes(dir, true)).toBe(0);
		} finally {
			logs.mockRestore();
		}
	});
});
