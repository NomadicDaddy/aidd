import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import {
	checkStagedReferences,
	settleStagedReferenceOutcome,
	stagedReferenceFindings,
} from '../../cli/src/orchestrator/run/staged-reference-guard.ts';
import {
	createOrchestratorTestContext,
	initializeGitProject,
	plan,
	runGit,
} from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// Layer 2 of runs-never-commit-staged-skill-references: a run whose own commits add, change or
// delete a staged reference is never accepted, whatever let the copy into the commit.

const { cleanup, makeStore } = createOrchestratorTestContext('staged-reference-guard');
afterAll(cleanup);

const staged = '.aidd/docs/reference/ref.md';
const stagedReferences = { guarded: [staged], staged: [staged] };

async function commitFile(projectDir: string, path: string, body: string): Promise<string> {
	await mkdir(join(projectDir, path, '..'), { recursive: true });
	await writeFile(join(projectDir, path), body);
	await runGit(projectDir, ['add', '-f', path]);
	await runGit(projectDir, ['commit', '-q', '-m', `add ${path}`]);
	return await git(projectDir, ['rev-parse', 'HEAD']);
}

describe('checkStagedReferences', () => {
	test("records a commit that adds a staged copy, and settles the run's success to exit 80", async () => {
		const store = await makeStore('unit-violation');
		await initializeGitProject(store.projectDir);
		const hash = await commitFile(store.projectDir, staged, '# ref\n');
		const acc = createRunAccumulator('guard_test', Date.now());
		acc.commitsCreated.push({ hash, subject: 'refresh' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: hash, path: staged, status: 'A' },
		]);
		expect(
			settleStagedReferenceOutcome(acc, orchestratorExitCodes.success, 'completed'),
		).toEqual({
			exitCode: orchestratorExitCodes.stagedReferenceCommitted,
			stopReason: 'exit_error',
		});
		expect(stagedReferenceFindings(acc)[0]).toContain(`${staged} (A in ${hash.slice(0, 8)})`);
	});

	test('passes a commit that leaves every staged path alone', async () => {
		const store = await makeStore('unit-clean');
		await initializeGitProject(store.projectDir);
		const hash = await commitFile(store.projectDir, 'src/work.ts', 'export {};\n');
		const acc = createRunAccumulator('guard_test', Date.now());
		acc.commitsCreated.push({ hash, subject: 'work' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([]);
	});

	test('fails closed on a commit whose changes cannot be read', async () => {
		const store = await makeStore('unit-unreadable');
		await initializeGitProject(store.projectDir);
		const acc = createRunAccumulator('guard_test', Date.now());
		const missing = 'f'.repeat(40);
		acc.commitsCreated.push({ hash: missing, subject: 'gone' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([{ commit: missing }]);
		expect(stagedReferenceFindings(acc)[0]).toContain(`${missing} (could not be read)`);
	});
});

describe('the guard reads every commit the run could land', () => {
	// A merge's default (combined) diff omits a path that only one parent brought in; the guard
	// reads a merge against its first parent, the branch the run landed it on.
	test('a merge that brings in a staged copy is caught through its first parent', async () => {
		const store = await makeStore('merge-first-parent');
		await initializeGitProject(store.projectDir);
		const base = await git(store.projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
		await git(store.projectDir, ['checkout', '-q', '-b', 'side']);
		await commitFile(store.projectDir, staged, '# ref\n');
		await git(store.projectDir, ['checkout', '-q', base]);
		await git(store.projectDir, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side']);
		const merge = await git(store.projectDir, ['rev-parse', 'HEAD']);
		const acc = createRunAccumulator('guard_test', Date.now());
		acc.commitsCreated.push({ hash: merge, subject: 'merge side' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: merge, path: staged, status: 'A' },
		]);
	});

	test('a commit range git cannot list fails closed instead of reading as empty', async () => {
		const store = await makeStore('range-unreadable');
		await initializeGitProject(store.projectDir);
		const acc = createRunAccumulator('guard_test', Date.now());
		const before = await git(store.projectDir, ['rev-parse', 'HEAD']);

		await checkStagedReferences(
			acc,
			plan(store.projectDir),
			{ stagedReferences },
			{
				after: 'e'.repeat(40),
				before,
			},
		);

		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: `${before}..${'e'.repeat(40)}` },
		]);
	});

	async function commitWithOtherRecord(projectDir: string): Promise<string> {
		await mkdir(join(projectDir, '.aidd', 'features', 'feature-other'), { recursive: true });
		await writeFile(
			join(projectDir, '.aidd', 'features', 'feature-other', 'feature.json'),
			'{}\n',
		);
		await runGit(projectDir, ['add', '-f', '.aidd/features/feature-other/feature.json']);
		return await commitFile(projectDir, staged, '# ref\n');
	}

	// Attribution drops a commit that touches a feature folder outside the run's set; in a private
	// worktree the merge would still take it, so every commit counts there.
	test('in a worktree, a commit that also touches an unselected record is still read', async () => {
		const store = await makeStore('worktree-unattributed');
		await initializeGitProject(store.projectDir);
		const baseSha = await git(store.projectDir, ['rev-parse', 'HEAD']);
		await runGit(store.projectDir, ['switch', '-q', '-c', 'aidd/guard']);
		const hash = await commitWithOtherRecord(store.projectDir);
		const acc = createRunAccumulator('guard_test', Date.now());
		const worktreePlan = {
			...plan(store.projectDir),
			worktree: { baseSha, branch: 'aidd/guard', dir: store.projectDir },
		};

		await checkStagedReferences(acc, worktreePlan, { stagedReferences });

		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: hash, path: staged, status: 'A' },
		]);
	});

	// In place, a commit attributed only once its feature completes is left unchecked, so the
	// run-end pass reads it against the final feature set.
	test('in place, a commit attribution skips is read again once its feature is the run’s', async () => {
		const store = await makeStore('in-place-late-attribution');
		await initializeGitProject(store.projectDir);
		const hash = await commitWithOtherRecord(store.projectDir);
		const acc = createRunAccumulator('guard_test', Date.now());
		acc.commitsCreated.push({ hash, subject: 'mixed' });

		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });
		expect(acc.stagedReferenceGuard?.violations).toEqual([]);

		acc.completedFeatures.add('feature-other');
		await checkStagedReferences(acc, plan(store.projectDir), { stagedReferences });
		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: hash, path: staged, status: 'A' },
		]);
	});

	// The worktree merge takes everything from its base, so the guard reads that whole range there,
	// with none of the in-place timestamp cutoff that hides a commit with an old committer date.
	test('in a worktree, a commit with an old committer date is still read', async () => {
		const store = await makeStore('worktree-old-date');
		await initializeGitProject(store.projectDir);
		const baseSha = await git(store.projectDir, ['rev-parse', 'HEAD']);
		await runGit(store.projectDir, ['switch', '-q', '-c', 'aidd/guard']);
		await mkdir(join(store.projectDir, '.aidd', 'docs', 'reference'), { recursive: true });
		await writeFile(join(store.projectDir, staged), '# ref\n');
		await runGit(store.projectDir, ['add', '-f', staged]);
		const old = '2001-01-01T00:00:00Z';
		const commit = Bun.spawn(['git', '-C', store.projectDir, 'commit', '-q', '-m', 'old'], {
			env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old },
			windowsHide: true,
		});
		expect(await commit.exited).toBe(0);
		const hash = await git(store.projectDir, ['rev-parse', 'HEAD']);
		const acc = createRunAccumulator('guard_test', Date.now());
		const worktreePlan = {
			...plan(store.projectDir),
			worktree: { baseSha, branch: 'aidd/guard', dir: store.projectDir },
		};

		await checkStagedReferences(
			acc,
			worktreePlan,
			{ stagedReferences },
			{ after: hash, before: baseSha, notBeforeMs: Date.now() },
		);

		expect(acc.stagedReferenceGuard?.violations).toEqual([
			{ commit: hash, path: staged, status: 'A' },
		]);
	});

	// An unresolved HEAD is either a repository with no commit yet, which has nothing to read, or a
	// read that failed, which the guard can't treat as empty.
	test('an unborn HEAD reads as no commits, and a HEAD git cannot read fails closed', async () => {
		const unborn = await makeStore('head-unborn');
		await runGit(unborn.projectDir, ['init', '-q']);
		const unbornAcc = createRunAccumulator('guard_test', Date.now());
		await checkStagedReferences(
			unbornAcc,
			plan(unborn.projectDir),
			{ stagedReferences },
			{ after: undefined, before: undefined },
		);
		expect(unbornAcc.stagedReferenceGuard?.violations).toEqual([]);

		const missing = await makeStore('head-missing');
		const missingAcc = createRunAccumulator('guard_test', Date.now());
		await checkStagedReferences(
			missingAcc,
			plan(missing.projectDir),
			{ stagedReferences },
			{ after: undefined, before: undefined },
		);
		expect(missingAcc.stagedReferenceGuard?.violations).toEqual([{ commit: 'root..HEAD' }]);
	});
});
