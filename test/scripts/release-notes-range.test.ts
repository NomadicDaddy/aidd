import { afterEach, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { formatReleaseNotes, readVersionInfo } from '../../scripts/lib/release/common.ts';
import { runReleaseNotes } from '../../scripts/release-notes.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A changelog shaped like aidd's: an Unreleased section, three stamped patches since the last
// published release (2.0.0), then that release and one older one.
const CHANGELOG = [
	'# Changelog',
	'',
	'## [Unreleased]',
	'',
	'- unreleased note',
	'- draft text that mentions ## [2.1.2] inline, which must not start the notes (Roger #75706)',
	'',
	'## [2.1.2] - 2026-11-29',
	'',
	'- fix two',
	'',
	'## [2.1.1] - 2026-11-28',
	'',
	'- fix one',
	'',
	'## [2.1.0] - Internal build, unshipped',
	'',
	'- feature',
	'',
	'## [2.0.0] - 2026-11-01',
	'',
	'- the last published release',
	'',
	'## [1.9.0] - 2026-10-01',
	'',
	'- older',
	'',
].join('\n');

let root = '';

afterEach(async () => {
	if (root) await removeTempTree(root);
	root = '';
});

async function project(): Promise<string> {
	root = await testTempDir('release-notes-range-');
	await writeFile(join(root, 'VERSION'), '2.1.2\n');
	await writeFile(join(root, 'package.json'), JSON.stringify({ version: '2.1.2' }));
	await Bun.write(join(root, 'docs', 'CHANGELOG.md'), CHANGELOG);
	return root;
}

describe('release notes range', () => {
	test('without --since, the notes hold only the newest version section', async () => {
		const notes = formatReleaseNotes(await readVersionInfo(await project()));
		expect(notes).toContain('## [2.1.2]');
		expect(notes).not.toContain('## [2.1.1]');
		expect(notes).not.toContain('unreleased note');
		// The inline mention in [Unreleased] doesn't start the notes: they open on the real heading.
		expect(notes).not.toContain('must not start the notes');
		expect(notes.startsWith('# aidd v2.1.2\n\n## [2.1.2] - 2026-11-29\n')).toBe(true);
	});

	test('with --since, the notes hold every section above the previous release', async () => {
		const notes = formatReleaseNotes(await readVersionInfo(await project(), '2.0.0'));
		expect(notes.startsWith('# aidd v2.1.2\n\n## [2.1.2] - 2026-11-29\n')).toBe(true);
		for (const heading of ['## [2.1.2]', '## [2.1.1]', '## [2.1.0]']) {
			expect(notes).toContain(heading);
		}
		expect(notes).toContain('- feature');
		expect(notes).not.toContain('## [2.0.0]');
		expect(notes).not.toContain('the last published release');
		expect(notes).not.toContain('unreleased note');
		expect(notes).not.toContain('must not start the notes');
	});

	test('a since-version the changelog does not name is refused', async () => {
		const dir = await project();
		await expect(readVersionInfo(dir, '1.8.0')).rejects.toThrow('no [1.8.0] heading');
		// A prefix of a real heading is not that heading.
		await expect(readVersionInfo(dir, '2.0')).rejects.toThrow('no [2.0] heading');
	});

	test('the workflow entry takes a v-prefixed tag and writes the ranged notes', async () => {
		const dir = await project();
		expect(await runReleaseNotes(dir, false, 'v2.0.0')).toBe(0);
		const notes = await Bun.file(join(dir, 'dist', 'release', 'release-notes.md')).text();
		expect(notes).toContain('## [2.1.0]');
		expect(notes).not.toContain('## [2.0.0]');
		expect(notes).not.toContain('unreleased note');
		// A tag the changelog doesn't name fails the job (exit 2) rather than writing notes.
		expect(await runReleaseNotes(dir, false, 'v1.8.0')).toBe(2);
		// --check is unchanged: parity only, whatever --since says, even a floor that doesn't exist.
		expect(await runReleaseNotes(dir, true)).toBe(0);
		expect(await runReleaseNotes(dir, true, 'v0.0.0')).toBe(0);
		expect(await runReleaseNotes(dir, true, 'v2.1.2')).toBe(0);
	});

	test('the version being released is refused as its own since-version', async () => {
		await expect(readVersionInfo(await project(), '2.1.2')).rejects.toThrow(
			'is the version being released',
		);
	});
});
