import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { copySkillContracts } from '../../cli/src/metadata/scaffoldSkillContracts.ts';
import {
	excludeStagedReferences,
	withManagedBlock,
} from '../../cli/src/metadata/staged-reference-exclude.ts';
import { repoLayout } from '../../cli/src/metadata/staged-reference-git.ts';
import { initGitAndProtectStaged } from '../../cli/src/metadata/scaffold.ts';
import {
	EXCLUDE_BLOCK_END,
	EXCLUDE_BLOCK_START,
	excludePattern,
} from '../../shared/src/git/exclude-block.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { plan } from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// Layer 1 of runs-never-commit-staged-skill-references: the copies aidd stages stay out of the
// agent's `git add`, whatever the project's .gitignore says, and a tracked reference is left
// exactly as tracked. Every repository here tracks .aidd/, with no ignore line for it, as
// fshr-infra-dash did when its refresh run committed four staged copies (b9fbd9d).

const deps = (contracts: string[]) => ({
	contracts,
	references: ['docs/reference/ref.md'],
	spernakitReferences: [],
});

async function aiddRoot(name: string): Promise<string> {
	const root = await testTempDir(`staged-root-${name}`);
	for (const [path, body] of [
		['skills/alpha/SKILL.md', '# alpha\n'],
		['skills/alpha/scripts/a.ts', 'export {};\n'],
		['skills/beta/SKILL.md', '# beta\n'],
		['docs/reference/ref.md', '# ref\n'],
	] as const) {
		await mkdir(join(root, path, '..'), { recursive: true });
		await writeFile(join(root, path), body);
	}
	return root;
}

async function trackingRepo(name: string): Promise<string> {
	const project = await testTempDir(`staged-project-${name}`);
	await git(project, ['init', '-q']);
	await git(project, ['config', 'user.name', 'Staged test']);
	await git(project, ['config', 'user.email', 'staged@example.invalid']);
	await mkdir(join(project, '.aidd'), { recursive: true });
	await writeFile(join(project, '.aidd', 'assertions.md'), '# assertions\n');
	await git(project, ['add', '-A']);
	await git(project, ['commit', '-q', '-m', 'base']);
	return project;
}

async function agentCommits(project: string): Promise<string[]> {
	await writeFile(join(project, '.aidd', 'assertions.md'), '# assertions, refreshed\n');
	await git(project, ['add', '-A']);
	await git(project, ['commit', '-q', '-m', 'refresh project artifacts']);
	return (await git(project, ['show', '--name-only', '--format=', 'HEAD'])).split('\n');
}

describe('staging keeps its copies out of the agent commit', () => {
	test("`git add -A` commits the agent's edit and none of the staged copies", async () => {
		const root = await aiddRoot('prevent');
		const project = await trackingRepo('prevent');
		const staged = await copySkillContracts(
			deps(['alpha']),
			root,
			join(project, '.aidd'),
			undefined,
			undefined,
		);

		expect(staged?.staged).toEqual([
			'.aidd/docs/reference/ref.md',
			'.aidd/skills/alpha/SKILL.md',
			'.aidd/skills/alpha/scripts/a.ts',
		]);
		expect(existsSync(join(project, '.aidd/skills/alpha/scripts/a.ts'))).toBe(true);
		expect(await agentCommits(project)).toEqual(['.aidd/assertions.md']);
	});

	// .gitignore outranks info/exclude, so a negation matching the file itself would show the copy.
	test('a .gitignore negation that would show a copy refuses staging before anything is copied', async () => {
		const root = await aiddRoot('negation');
		const project = await trackingRepo('negation');
		await writeFile(join(project, '.gitignore'), '!*.md\n');

		await expect(
			copySkillContracts(deps([]), root, join(project, '.aidd'), undefined, undefined),
		).rejects.toThrow(
			/Staging refused: .*\.aidd\/docs\/reference\/ref\.md \(shown by \.gitignore:1:!\*\.md\)/u,
		);
		expect(existsSync(join(project, '.aidd/docs/reference/ref.md'))).toBe(false);
	});

	// A negation of the folder alone doesn't reach the file the block names, so it stays hidden.
	test('a folder negation such as !.aidd/docs/ leaves the staged file out of the commit', async () => {
		const root = await aiddRoot('folder-negation');
		const project = await trackingRepo('folder-negation');
		await writeFile(join(project, '.gitignore'), '!.aidd/docs/\n');
		await git(project, ['add', '.gitignore']);
		await git(project, ['commit', '-q', '-m', 'ignore rules']);

		await copySkillContracts(deps([]), root, join(project, '.aidd'), undefined, undefined);

		expect(existsSync(join(project, '.aidd/docs/reference/ref.md'))).toBe(true);
		expect(await agentCommits(project)).toEqual(['.aidd/assertions.md']);
	});

	test('two stagings from different worktrees keep both sets in the shared block', async () => {
		const root = await aiddRoot('disjoint');
		const project = await trackingRepo('disjoint');
		const other = join(await testTempDir('staged-worktree'), 'wt');
		await git(project, ['worktree', 'add', '-q', '-b', 'run', other]);

		await copySkillContracts(
			deps(['alpha']),
			root,
			join(project, '.aidd'),
			undefined,
			undefined,
		);
		await copySkillContracts(deps(['beta']), root, join(other, '.aidd'), undefined, undefined);

		const layout = await repoLayout(project);
		const block = await readFile(layout?.excludeFile ?? '', 'utf8');
		for (const path of [
			'skills/alpha/SKILL.md',
			'skills/beta/SKILL.md',
			'docs/reference/ref.md',
		]) {
			expect(block).toContain(`/.aidd/${path}`);
		}
		expect(await agentCommits(other)).toEqual(['.aidd/assertions.md']);
	});
});

describe('a reference the repository already tracks', () => {
	async function tracked(name: string): Promise<{ project: string; root: string }> {
		const root = await aiddRoot(name);
		const project = await trackingRepo(name);
		await mkdir(join(project, '.aidd/docs/reference'), { recursive: true });
		await writeFile(join(project, '.aidd/docs/reference/ref.md'), "# the project's own copy\n");
		await git(project, ['add', '-A']);
		await git(project, ['commit', '-q', '-m', 'track the reference']);
		return { project, root };
	}

	test('is left exactly as tracked and kept out of the guarded set when clean', async () => {
		const { project, root } = await tracked('clean');
		const staged = await copySkillContracts(
			deps([]),
			root,
			join(project, '.aidd'),
			undefined,
			undefined,
		);

		expect(await readFile(join(project, '.aidd/docs/reference/ref.md'), 'utf8')).toBe(
			"# the project's own copy\n",
		);
		expect(staged).toMatchObject({ guarded: [], staged: [] });
	});

	test('is left as the operator edited it, and guarded, when dirty or indexed', async () => {
		for (const indexed of [false, true]) {
			const { project, root } = await tracked(indexed ? 'indexed' : 'dirty');
			await writeFile(
				join(project, '.aidd/docs/reference/ref.md'),
				'# an edit in progress\n',
			);
			if (indexed) await git(project, ['add', '.aidd/docs/reference/ref.md']);
			const staged = await copySkillContracts(
				deps([]),
				root,
				join(project, '.aidd'),
				undefined,
				undefined,
			);

			expect(await readFile(join(project, '.aidd/docs/reference/ref.md'), 'utf8')).toBe(
				'# an edit in progress\n',
			);
			expect(staged).toMatchObject({ guarded: ['.aidd/docs/reference/ref.md'], staged: [] });
		}
	});
});

describe('the managed exclude block', () => {
	test('takes the union of its lines and never touches the lines around it', () => {
		const current = `# mine\n${EXCLUDE_BLOCK_START}\n/.aidd/a.md\n${EXCLUDE_BLOCK_END}\n/build/\n`;
		expect(withManagedBlock(current, ['/.aidd/b.md', '/.aidd/a.md'])).toBe(
			`# mine\n/build/\n${EXCLUDE_BLOCK_START}\n/.aidd/a.md\n/.aidd/b.md\n${EXCLUDE_BLOCK_END}\n`,
		);
	});

	test('escapes git pattern characters in a literal path', () => {
		expect(excludePattern('.aidd/docs/file[1]*?.md')).toBe('/.aidd/docs/file\\[1]\\*\\?.md');
	});

	test('a second writer waits for the lock and never takes it over', async () => {
		const project = await trackingRepo('lock');
		const layout = await repoLayout(project);
		if (layout === undefined) throw new Error('no repository');
		const lock = `${layout.excludeFile}.aidd.lock`;
		await mkdir(join(layout.excludeFile, '..'), { recursive: true });
		await writeFile(lock, '');
		setTimeout(() => void unlink(lock), 300);

		await excludeStagedReferences(layout, ['.aidd/x.md']);

		expect(await readFile(layout.excludeFile, 'utf8')).toContain('/.aidd/x.md');
		expect(existsSync(lock)).toBe(false);
	});
});

// A fresh project is staged before git init (app.ts: scaffold, then initGitAndProtectStaged), so
// its copies are protected the moment the repository exists, before the run dispatches.
// A project is staged before `--init-git-after-scaffold` creates its repository (app.ts: scaffold,
// then initGitAndProtectStaged). Whether it had none, or sat inside an enclosing checkout whose
// exclude file took the copies, they are protected in the new repository before the run dispatches.
describe('a project staged before git init creates its repository', () => {
	const copies = [
		'.aidd/docs/reference/ref.md',
		'.aidd/skills/alpha/SKILL.md',
		'.aidd/skills/alpha/scripts/a.ts',
	];

	for (const enclosed of [false, true]) {
		test(`is protected in the new repository (${enclosed ? 'inside an enclosing checkout' : 'no repository before'})`, async () => {
			const root = await aiddRoot(enclosed ? 'enclosed' : 'fresh');
			const outer = await testTempDir(`staged-project-${enclosed ? 'enclosed' : 'fresh'}`);
			if (enclosed) await git(outer, ['init', '-q']);
			const project = enclosed ? join(outer, 'app') : outer;
			await mkdir(project, { recursive: true });
			const before = await copySkillContracts(
				deps(['alpha']),
				root,
				join(project, '.aidd'),
				undefined,
				undefined,
			);
			expect(before?.root === undefined).toBe(!enclosed);

			const after = await initGitAndProtectStaged(
				plan(project, ['--init-git-after-scaffold']),
				before,
			);

			expect(after).toMatchObject({ guarded: copies, staged: copies });
			expect(after?.root).not.toBe(before?.root);
			// What the agent's first `git add -A` would take: its own file, none of the copies.
			await mkdir(join(project, 'src'), { recursive: true });
			await writeFile(join(project, 'src', 'app.ts'), 'export {};\n');
			await git(project, ['add', '-A']);
			const added = (await git(project, ['diff', '--cached', '--name-only'])).split('\n');
			expect(added).toContain('src/app.ts');
			expect(added.filter((path) => copies.includes(path))).toEqual([]);
		});
	}
});
