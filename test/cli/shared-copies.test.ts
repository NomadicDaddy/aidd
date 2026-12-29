import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, link, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { excludeStagedReferences } from '../../cli/src/metadata/staged-reference-exclude.ts';
import { repoLayout } from '../../cli/src/metadata/staged-reference-git.ts';
import { EXCLUDE_BLOCK_START } from '../../shared/src/git/exclude-block.ts';
import { SHARED_COPY_LIST } from '../../shared/src/git/shared-copy-list.ts';
import { git } from './_helpers/run-close-fixture.ts';
import {
	excludeText,
	putFile,
	readText,
	RULES,
	share,
	sharedFixture,
	status,
} from './_helpers/shared-copies-fixture.ts';

// remediation-20261229-shared-copies-dirty-the-project-they-land-in: a run's copies of the shared
// files never show up as changes, and a person's file at the same path is neither overwritten nor
// hidden.

const LINE = '/AGENTS.md';

describe('a shared file copied into a repository', () => {
	test('without a .gitignore, is hidden from status and from git add --all', async () => {
		const { project, source } = await sharedFixture();

		expect(await share(project, { sharedFiles: [source] })).toEqual([]);

		expect(await readText(project, 'AGENTS.md')).toBe(RULES);
		expect(await status(project)).toBe('');
		expect((await excludeText(project)).split('\n')).toContain(LINE);
		await putFile(project, 'new.ts', 'export {};\n');
		await git(project, ['add', '--all']);
		expect(await git(project, ['diff', '--cached', '--name-only'])).toBe('new.ts');
	});

	test('gets no line where the project ignores it, and is still known as a copy', async () => {
		const { project, source } = await sharedFixture({ '.gitignore': 'AGENTS.md\n' });
		await share(project, { sharedFiles: [source] });
		expect(await excludeText(project)).not.toContain(EXCLUDE_BLOCK_START);

		await writeFile(source, '# newer rules\n');
		expect(await share(project, { sharedFiles: [source] })).toEqual([]);
		expect(await readText(project, 'AGENTS.md')).toBe('# newer rules\n');
	});

	test('is not copied over a tracked file, which gets no line', async () => {
		const { project, source } = await sharedFixture({ 'AGENTS.md': '# ours\n' });
		expect(await share(project, { sharedFiles: [source] })).toEqual([]);
		expect(await readText(project, 'AGENTS.md')).toBe('# ours\n');
		expect(await excludeText(project)).not.toContain(LINE);
		expect(await status(project)).toBe('');
	});

	test('loses its line once the project tracks the file', async () => {
		const { project, source } = await sharedFixture();
		await share(project, { sharedFiles: [source] });
		await git(project, ['add', '--force', 'AGENTS.md']);
		await git(project, ['commit', '-q', '-m', 'track it']);
		await writeFile(source, '# newer rules\n');

		await share(project, { sharedFiles: [source] });

		expect(await excludeText(project)).not.toContain(LINE);
		expect(await readText(project, 'AGENTS.md')).toBe(RULES);
	});

	test('is not copied where a rule re-includes it, said once', async () => {
		const { project, source } = await sharedFixture({ '.gitignore': '!AGENTS.md\n' });
		const warnings = await share(project, { sharedFiles: [source] });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('AGENTS.md: the rule .gitignore:1:!AGENTS.md');
		expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
		expect(await excludeText(project)).not.toContain(LINE);
	});

	test('is taken away again when a rule re-includes it later', async () => {
		const { project, source } = await sharedFixture();
		await share(project, { sharedFiles: [source] });
		await putFile(project, '.gitignore', '!AGENTS.md\n');
		await git(project, ['add', '.gitignore']);
		await git(project, ['commit', '-q', '-m', 'show it']);
		expect(await status(project)).toBe('?? AGENTS.md');

		expect(await share(project, { sharedFiles: [source] })).toHaveLength(1);
		expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
		expect(await status(project)).toBe('');
	});

	test('follows a changed source on the next run, and a second run changes nothing', async () => {
		const { project, source } = await sharedFixture();
		await share(project, { sharedFiles: [source] });
		const before = await excludeText(project);
		expect(await share(project, { sharedFiles: [source] })).toEqual([]);
		expect(await excludeText(project)).toBe(before);

		await writeFile(source, '# newer rules\n');
		expect(await share(project, { sharedFiles: [source] })).toEqual([]);
		expect(await readText(project, 'AGENTS.md')).toBe('# newer rules\n');
		expect(await status(project)).toBe('');
	});
});

describe("a person's file at the path", () => {
	for (const [name, text] of [
		['other text', '# mine\n'],
		['the same bytes as the source', RULES],
	] as const) {
		test(`with ${name} stays as it is and visible, also when the source changes`, async () => {
			const { project, source } = await sharedFixture();
			await writeFile(join(project, 'AGENTS.md'), text);
			for (const version of [RULES, '# newer rules\n']) {
				await writeFile(source, version);
				const warnings = await share(project, { sharedFiles: [source] });
				expect(warnings).toHaveLength(1);
				expect(warnings[0]).toContain('AGENTS.md');
				expect(await readText(project, 'AGENTS.md')).toBe(text);
				expect(await status(project)).toBe('?? AGENTS.md');
			}
		});
	}

	test('is what a copy becomes once a person changes it, configured or not', async () => {
		for (const configured of [true, false]) {
			const { project, source } = await sharedFixture();
			await share(project, { sharedFiles: [source] });
			await writeFile(join(project, 'AGENTS.md'), '# my edit\n');

			const warnings = await share(project, { sharedFiles: configured ? [source] : [] });

			expect(warnings).toHaveLength(1);
			expect(await readText(project, 'AGENTS.md')).toBe('# my edit\n');
			expect(await status(project)).toBe('?? AGENTS.md');
			expect(await excludeText(project)).not.toContain(LINE);
		}
	});

	test('inside a folder of that name stays visible', async () => {
		const { project, source } = await sharedFixture();
		await putFile(project, 'AGENTS.md/notes.txt', 'mine\n');
		expect(await share(project, { sharedFiles: [source] })).toHaveLength(1);
		expect(await status(project)).toBe('?? AGENTS.md/notes.txt');
	});

	test("is visible again on the next run, also when aidd's list was lost", async () => {
		const { project, source } = await sharedFixture();
		await share(project, { sharedFiles: [source] });
		const layout = await repoLayout(project);
		if (layout === undefined) throw new Error('no repository');
		await excludeStagedReferences(layout, ['.aidd/skills/a.md']);
		await unlink(join(project, '.git', 'info', SHARED_COPY_LIST));
		await writeFile(join(project, 'AGENTS.md'), '# mine\n');

		expect(await share(project, { sharedFiles: [source] })).toHaveLength(1);

		expect(await status(project)).toBe('?? AGENTS.md');
		expect(await readText(project, 'AGENTS.md')).toBe('# mine\n');
		expect(await excludeText(project)).toContain('/.aidd/skills/a.md');
	});

	test('put there after a person deleted the copy counts as theirs', async () => {
		const { project, source } = await sharedFixture();
		await share(project, { sharedFiles: [source] });
		await unlink(join(project, 'AGENTS.md'));
		await share(project, {});
		await writeFile(join(project, 'AGENTS.md'), RULES);
		expect(await status(project)).toBe('?? AGENTS.md');
		expect(await share(project, { sharedFiles: [source] })).toHaveLength(1);
	});
});

describe('a shared directory', () => {
	test("meets a person's folder file by file", async () => {
		const { project, source } = await sharedFixture({ 'tools/tracked.md': 'tracked\n' });
		const dir = join(source, '..', 'tools');
		for (const path of ['a.md', 'deep/b.md', 'mine.md', 'tracked.md']) {
			await putFile(dir, path, `shared ${path}\n`);
		}
		await putFile(project, 'tools/mine.md', 'mine\n');
		await putFile(project, 'tools/other.md', 'other\n');

		const warnings = await share(project, { sharedDirs: [dir] }, 'initializer');

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('tools/mine.md');
		expect(await readText(project, 'tools/deep/b.md')).toBe('shared deep/b.md\n');
		expect(await readText(project, 'tools/mine.md')).toBe('mine\n');
		expect(await readText(project, 'tools/tracked.md')).toBe('tracked\n');
		expect(await status(project)).toBe('?? tools/mine.md\n?? tools/other.md');
		const lines = (await excludeText(project)).split('\n');
		expect(lines).toContain('/tools/a.md');
		expect(lines).toContain('/tools/deep/b.md');
		expect(lines).not.toContain('/tools');
	});
});

describe('a linked worktree', () => {
	async function withWorktree() {
		const fixture = await sharedFixture();
		const linked = join(fixture.project, '..', 'linked');
		await git(fixture.project, ['worktree', 'add', '-q', '-b', 'feature', linked]);
		return { ...fixture, linked };
	}

	test('gets its own copy, hidden there and in the main checkout', async () => {
		const { linked, project, source } = await withWorktree();
		expect(await share(linked, { sharedFiles: [source] })).toEqual([]);
		expect(await share(project, { sharedFiles: [source] })).toEqual([]);
		expect(await readText(linked, 'AGENTS.md')).toBe(RULES);
		expect(await readText(project, 'AGENTS.md')).toBe(RULES);
		expect(await status(linked)).toBe('');
		expect(await status(project)).toBe('');
	});

	test("with a person's file keeps the line, and so the copy, out of the main checkout", async () => {
		const { linked, project, source } = await withWorktree();
		await writeFile(join(linked, 'AGENTS.md'), RULES);
		const warnings = await share(project, { sharedFiles: [source] });
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('linked');
		expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
		expect(await status(linked)).toBe('?? AGENTS.md');
	});

	test('where a person changed the copy shows it, and the main copy goes with the line', async () => {
		const { linked, project, source } = await withWorktree();
		await share(project, { sharedFiles: [source] });
		await share(linked, { sharedFiles: [source] });
		await writeFile(join(linked, 'AGENTS.md'), '# my edit\n');

		await share(linked, { sharedFiles: [source] });

		expect(await status(linked)).toBe('?? AGENTS.md');
		expect(await readText(linked, 'AGENTS.md')).toBe('# my edit\n');
		expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
		expect(await status(project)).toBe('');
	});

	test("that is no checkout anymore doesn't stop later runs", async () => {
		const { linked, project, source } = await withWorktree();
		await share(linked, { sharedFiles: [source] });
		await unlink(join(linked, '.git'));
		await writeFile(join(project, 'AGENTS.md'), '# mine\n');
		expect(await share(project, { sharedFiles: [source] })).toHaveLength(1);
		expect(await status(project)).toBe('?? AGENTS.md');
		expect(await readText(linked, 'AGENTS.md')).toBe(RULES);
	});

	test("that was removed doesn't keep a line that hides a person's file", async () => {
		const { linked, project, source } = await withWorktree();
		await share(linked, { sharedFiles: [source] });
		await git(project, ['worktree', 'remove', '--force', linked]);
		await writeFile(join(project, 'AGENTS.md'), '# mine\n');
		expect(await status(project)).toBe('');

		await share(project, {});

		expect(await status(project)).toBe('?? AGENTS.md');
		expect(await readText(project, 'AGENTS.md')).toBe('# mine\n');
		expect(await excludeText(project)).not.toContain(LINE);
	});

	test("with a copy doesn't hide a person's file elsewhere, configured or not", async () => {
		for (const configured of [true, false]) {
			const { linked, project, source } = await withWorktree();
			await share(linked, { sharedFiles: [source] });
			await writeFile(join(project, 'AGENTS.md'), '# mine\n');

			await share(project, configured ? { sharedFiles: [source] } : {});

			expect(await status(project)).toBe('?? AGENTS.md');
			expect(await status(linked)).toBe('');
			expect(existsSync(join(linked, 'AGENTS.md'))).toBe(false);
		}
	});

	test('keeps its copy and the line while nothing of a person stands elsewhere', async () => {
		const { linked, project, source } = await withWorktree();
		await share(linked, { sharedFiles: [source] });
		expect(await share(project, {})).toEqual([]);
		expect(await readText(linked, 'AGENTS.md')).toBe(RULES);
		expect(await status(linked)).toBe('');
	});

	test("aidd made for a run doesn't count as a person's checkout", async () => {
		const { project, source } = await sharedFixture();
		const run = join(project, '..', 'run');
		await git(project, ['worktree', 'add', '-q', '-b', 'aidd/run-1', run]);
		await putFile(run, 'AGENTS.md', '# seeded\n');
		expect(await share(project, { sharedFiles: [source] })).toEqual([]);
		expect(await readText(project, 'AGENTS.md')).toBe(RULES);
	});
});

describe('the managed block', () => {
	test("keeps the staged references' lines and a person's own when a copy's line goes", async () => {
		const { project, source } = await sharedFixture();
		const layout = await repoLayout(project);
		if (layout === undefined) throw new Error('no repository');
		await mkdir(join(project, '.git', 'info'), { recursive: true });
		await appendFile(layout.excludeFile, '/mine/\n');
		await excludeStagedReferences(layout, ['.aidd/docs/ref.md']);
		const before = await excludeText(project);
		await share(project, { sharedFiles: [source] });
		await writeFile(join(project, 'AGENTS.md'), '# my edit\n');
		await share(project, { sharedFiles: [source] });
		expect(await excludeText(project)).toBe(before);
		expect(before).toContain('/mine/');
		expect(before).toContain('/.aidd/docs/ref.md');
	});

	test("that can't be written refuses the copy with one warning", async () => {
		const { project, source } = await sharedFixture();
		const exclude = join(project, '.git', 'info', 'exclude');
		await rm(exclude, { force: true });
		await putFile(project, '../dotfiles/exclude', '');
		await mkdir(join(project, '.git', 'info'), { recursive: true });
		// A second hard link: aidd never writes through one.
		await link(join(project, '..', 'dotfiles', 'exclude'), exclude);

		const warnings = await share(project, { sharedFiles: [source] });

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('AGENTS.md');
		expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
		expect(await status(project)).toBe('');
	});
});

describe('a project without a repository', () => {
	test('keeps its copy current, and hides it once the project has one', async () => {
		const { project, source } = await sharedFixture();
		const plain = join(project, '..', 'plain');
		await mkdir(join(plain, '.aidd'), { recursive: true });
		await share(plain, { sharedFiles: [source] });
		await writeFile(source, '# newer rules\n');
		expect(await share(plain, { sharedFiles: [source] })).toEqual([]);
		expect(await readText(plain, 'AGENTS.md')).toBe('# newer rules\n');

		await git(plain, ['init', '-q']);
		expect(await share(plain, { sharedFiles: [source] })).toEqual([]);
		expect(await status(plain)).toBe('');
	});
});
