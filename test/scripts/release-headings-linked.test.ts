import { afterEach, describe, expect, test } from 'bun:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { validateFreshRelease } from '../../scripts/lib/fresh-release/validation.ts';
import {
	assertVersionParity,
	formatReleaseNotes,
	readVersionInfo,
} from '../../scripts/lib/release/common.ts';
import { versionHeadings } from '../../scripts/lib/release/headings.ts';
import { findBareMentions } from '../../scripts/lib/release/mentions.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// remediation-20261216-release-headings-read-reference-link-labels: a Keep a Changelog footer
// defines a link for each heading's label, so `## [3.1.0]` parses as a link reference. The release
// checks read it the same as an undefined label, and the footer never lands in the notes (Roger
// #100207, #100212).

const UNRELEASED = ['## [Unreleased]', '', '- not stamped yet', ''];
const V310 = ['## [3.1.0] - 2026-12-01', '', '- the newest fix', ''];
const V300 = ['## [3.0.0] - 2026-11-01', '', '- the release before', ''];
const FOOTER = [
	'[Unreleased]: https://example.com/compare/v3.1.0...HEAD',
	'[3.1.0]: https://example.com/releases/v3.1.0',
	'[3.0.0]: https://example.com/releases/v3.0.0',
	'',
];

function changelog(sections: string[][], footer: boolean): string {
	return ['# Changelog', '', ...sections.flat(), ...(footer ? FOOTER : [])].join('\n');
}

const roots: string[] = [];

afterEach(async () => {
	for (const root of roots.splice(0)) await removeTempTree(root);
});

async function project(version: string, text: string): Promise<string> {
	const root = await testTempDir('release-headings-linked-');
	roots.push(root);
	await mkdir(join(root, 'docs'), { recursive: true });
	await writeFile(join(root, 'VERSION'), `${version}\n`);
	await writeFile(join(root, 'package.json'), JSON.stringify({ version }));
	await writeFile(join(root, 'docs', 'CHANGELOG.md'), text);
	return root;
}

async function notes(text: string, since?: string): Promise<string> {
	return formatReleaseNotes(await readVersionInfo(await project('3.1.0', text), since));
}

describe('version headings whose label has a link definition', () => {
	test('read the same labels, lines and offsets with or without the footer', () => {
		const sections = [UNRELEASED, V310, V300];
		const plain = versionHeadings(fromMarkdown(changelog(sections, false)));
		expect(versionHeadings(fromMarkdown(changelog(sections, true)))).toEqual(plain);
		expect(plain.map(({ label }) => label)).toEqual(['Unreleased', '3.1.0', '3.0.0']);
	});

	test('read collapsed and full references by their visible label', () => {
		const text = [
			'## [3.1.0][] - 2026-12-01',
			'',
			'## [3.0.0][v300] - 2026-11-01',
			'',
			'[3.1.0]: https://example.com/a',
			'[v300]: https://example.com/b',
			'',
		].join('\n');
		expect(versionHeadings(fromMarkdown(text)).map(({ label }) => label)).toEqual([
			'3.1.0',
			'3.0.0',
		]);
	});

	test('leave a heading-shaped line in a code block out, with its label defined', () => {
		const text = changelog([['```md', '## [9.9.9] - example', '```', ''], V310], false);
		const linked = `${text}[9.9.9]: https://example.com/x\n[3.1.0]: https://example.com/y\n`;
		expect(versionHeadings(fromMarkdown(linked)).map(({ label }) => label)).toEqual(['3.1.0']);
	});

	for (const sections of [[UNRELEASED, V310], [V310]]) {
		test(`one released version${sections.length > 1 ? ' under a linked [Unreleased]' : ''}: parity passes and the notes match the unlinked ones byte for byte`, async () => {
			const linked = changelog(sections, true);
			expect(
				assertVersionParity(await readVersionInfo(await project('3.1.0', linked))),
			).toEqual([]);
			const rendered = await notes(linked);
			expect(rendered).toBe(await notes(changelog(sections, false)));
			expect(rendered).not.toContain(']: https');
			expect(rendered).toBe('# aidd v3.1.0\n\n## [3.1.0] - 2026-12-01\n\n- the newest fix\n');
		});
	}

	test('the --since notes match the unlinked ones byte for byte', async () => {
		const sections = [UNRELEASED, V310, ['## [3.0.1] - 2026-11-15', '', '- a patch', ''], V300];
		const rendered = await notes(changelog(sections, true), '3.0.0');
		expect(rendered).toBe(await notes(changelog(sections, false), '3.0.0'));
		expect(rendered).toContain('- a patch');
		expect(rendered).not.toContain('the release before');
	});

	test('a definition the notes use is copied after them, and the heading links are not', async () => {
		const body = ['## [3.1.0] - 2026-12-01', '', '- see [the docs][docs]', ''];
		const text = changelog([body], true).replace(
			'[3.0.0]: https://example.com/releases/v3.0.0',
			'[docs]: https://example.com/docs "the\nguide"\n[docs]: https://example.com/second',
		);
		expect(await notes(text)).toBe(
			'# aidd v3.1.0\n\n## [3.1.0] - 2026-12-01\n\n- see [the docs][docs]\n\n[docs]: https://example.com/docs "the\nguide"\n',
		);
	});

	// Roger #100222: the winning [docs] sits above the notes and a shadowed one inside them, with a
	// later section after it so it is not part of the footer.
	test('a copied definition still wins over a later one inside the notes', async () => {
		const unreleased = ['## [Unreleased]', '', '[docs]: https://example.com/winner', ''];
		const body = [
			'## [3.1.0] - 2026-12-01',
			'',
			'- see [the docs][docs]',
			'',
			'[docs]: https://example.com/shadowed',
			'',
		];
		const rendered = await notes(changelog([unreleased, body, V300], true));
		const definitions = fromMarkdown(rendered).children.filter(
			(node) => node.type === 'definition',
		);
		expect(definitions.map(({ url }) => url)).toEqual(['https://example.com/winner']);
		expect(rendered).not.toContain('shadowed');
		expect(rendered).toContain('- see [the docs][docs]');
	});

	test('a linked [Unreleased] out of place is still refused', async () => {
		const text = changelog([V310, UNRELEASED, V300], true);
		const root = await project('3.1.0', text);
		await expect(readVersionInfo(root)).rejects.toThrow(
			'docs/CHANGELOG.md: [Unreleased] must be the first section, if present',
		);
	});

	test('the fresh-release check accepts a linked newest heading', async () => {
		const root = await project('3.1.0', changelog([UNRELEASED, V310, V300], true));
		for (const args of [
			['init', '--quiet'],
			['add', '.'],
		]) {
			const run = Bun.spawnSync(['git', '-C', root, ...args], { windowsHide: true });
			if (run.exitCode !== 0) throw new Error(`git ${args[0]} failed`);
		}
		expect(await validateFreshRelease(root)).toEqual([]);
	});

	test('the mention check names a linked heading', () => {
		const text = changelog(
			[UNRELEASED, ['## [3.1.0] - 2026-12-01', '', '- thanks @someone', '']],
			true,
		);
		expect(
			findBareMentions(text).map(({ heading, mention }) => ({ heading, mention })),
		).toEqual([{ heading: '[3.1.0]', mention: '@someone' }]);
	});
});
