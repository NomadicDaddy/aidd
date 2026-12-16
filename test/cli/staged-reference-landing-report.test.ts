import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WorktreePlan } from 'aidd-shared/plan/types';

import type { MergeConflictResolver } from '../../cli/src/orchestrator/run/merge-resolver.ts';
import type { RefusedLanding } from '../../cli/src/orchestrator/run/staged-reference-landing.ts';
import type { WorktreeFinalization } from '../../cli/src/orchestrator/run/worktree-evidence.ts';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { finalizeRunWorktree } from '../../cli/src/orchestrator/run/worktree-evidence.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { seedWorktreeMetadata } from '../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import {
	completeFeature,
	createOrchestratorTestContext,
	FakeBackend,
	plan,
	rootDir,
	slowOrchestratorTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';
import { git } from './_helpers/run-close-fixture.ts';

// remediation-20261215-merge-back-staged-reference-refusal-is-reported: when merge-back refuses
// commits that touch staged references, the run's ledger line and summary say so, name every commit
// and path with where it came from, and give advice that fits. Canonical stays untouched, the exit
// is still 77 and the checkout is kept, as 3.11.13 set.

const REF = '.aidd/docs/reference/ref.md';
const TWO = '.aidd/docs/reference/two.md';
const guarded = [REF, TWO];

const { cleanup, makeStore } = createOrchestratorTestContext('staged-landing-report');
afterAll(cleanup);

async function projectWithRunWorktree(root: string): Promise<{
	projectDir: string;
	worktree: WorktreePlan;
}> {
	const projectDir = join(root, 'project');
	await mkdir(projectDir, { recursive: true });
	await git(projectDir, ['init', '-q', '-b', 'main']);
	await appendFile(
		join(projectDir, '.git', 'config'),
		'[user]\n\temail = test@aidd.local\n\tname = aidd test\n',
	);
	await writeFile(join(projectDir, '.gitignore'), '/.aidd/\n');
	await writeFile(join(projectDir, 'file.txt'), 'base\n');
	await git(projectDir, ['add', '.']);
	await git(projectDir, ['commit', '-q', '-m', 'base']);
	const worktree = await createRunWorktree(projectDir, 'run1', { baseDir: join(root, 'wt') });
	if (worktree === null) throw new Error('no run worktree');
	return { projectDir, worktree };
}

// A staged copy committed in `dir`, forced past the .aidd ignore as a careless agent would.
async function addStagedCopy(dir: string, path: string): Promise<void> {
	await mkdir(join(dir, '.aidd', 'docs', 'reference'), { recursive: true });
	await writeFile(join(dir, path), '# staged copy\n');
	await git(dir, ['add', '-f', path]);
}

async function commitStagedCopy(dir: string, path: string): Promise<string> {
	await addStagedCopy(dir, path);
	await git(dir, ['commit', '-q', '-m', `copy ${path}`]);
	return await git(dir, ['rev-parse', 'HEAD']);
}

// Finalize with the given check, then run the orchestrator with that finalization and return the
// run's written ledger line and exit code.
async function ledgerFor(finalization: WorktreeFinalization, scope: string) {
	const store = await makeStore(scope);
	const backend = new FakeBackend(
		[
			{
				chunk: 'AIDD_RESULT: {"featureId":"feature-core","status":"completed","passes":true}\n',
				type: 'assistant_text',
			},
			{ exitCode: 0, filesModified: ['x.ts'], type: 'done' },
		],
		() => completeFeature(store, 'feature-core'),
	);
	const exitCode = await runOrchestrator(plan(store.projectDir), {
		backend,
		finalizeWorktree: async () => finalization,
		rootDir,
		store,
	});
	const lines = (await readFile(metadataPath(store.projectDir, 'runs.jsonl'), 'utf8'))
		.split('\n')
		.filter((line) => line.trim() !== '');
	const ledger = JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;
	return { exitCode, ledger };
}

describe('a refused landing is reported in the summary and the ledger', () => {
	test(
		'commits that escaped the in-run guard are named as run-branch commits',
		async () => {
			const root = await testTempDir('staged-landing-run-branch');
			try {
				const { projectDir, worktree } = await projectWithRunWorktree(root);
				const live = await git(projectDir, ['rev-parse', 'HEAD']);
				// The guard never saw these: the check names them as the tip, as if they escaped it.
				const first = await commitStagedCopy(worktree.dir, REF);
				const second = await commitStagedCopy(worktree.dir, TWO);
				const session = await seedWorktreeMetadata(projectDir, worktree.dir);

				const finalization = await finalizeRunWorktree({
					exitCode: orchestratorExitCodes.success,
					mergeCheck: { guarded, tip: second },
					projectDir,
					session,
					worktree,
				});

				expect(finalization.mergeStatus).toBe('refused');
				expect(finalization.overrideExitCode).toBe(
					orchestratorExitCodes.mergeConflictParked,
				);
				expect(finalization.metadataApplied).toBeUndefined();
				expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(live);
				expect(existsSync(worktree.dir)).toBe(true);
				const refused: RefusedLanding[] = [
					{ commit: second, origin: 'run-branch', path: TWO, status: 'A' },
					{ commit: first, origin: 'run-branch', path: REF, status: 'A' },
				];
				expect(finalization.landingRefusal?.refused).toEqual(refused);

				const { exitCode, ledger } = await ledgerFor(finalization, 'landing-run-branch');
				expect(exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
				expect(ledger.exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
				expect(ledger.stopReason).toBe('staged_reference_landing_refused');
				expect(ledger.stagedReferenceLandingRefusal).toEqual(refused);
				const summary = String(ledger.summary);
				expect(summary).toContain(`${first} (run branch) touches ${REF} (A)`);
				expect(summary).toContain(`${second} (run branch) touches ${TWO} (A)`);
				expect(summary).toContain('drop the staged copy from each run-branch commit named');
				expect(summary).not.toContain("conflict resolver's merge commit was discarded");
				expect(summary).not.toContain('resolve the run branch manually');
				expect(summary).toContain(`preserved at ${worktree.dir}`);
			} finally {
				await removeTempTree(root);
			}
		},
		slowOrchestratorTestTimeoutMs,
	);

	test(
		"a conflict resolver's merge commit is named as such, with each path it touched",
		async () => {
			const root = await testTempDir('staged-landing-resolver');
			try {
				const { projectDir, worktree } = await projectWithRunWorktree(root);
				await writeFile(join(worktree.dir, 'file.txt'), 'from the run\n');
				await git(worktree.dir, ['commit', '-q', '-am', 'run edit']);
				const tip = await git(worktree.dir, ['rev-parse', 'HEAD']);
				await writeFile(join(projectDir, 'file.txt'), 'from canonical\n');
				await git(projectDir, ['commit', '-q', '-am', 'canonical edit']);
				const live = await git(projectDir, ['rev-parse', 'HEAD']);
				const resolveConflict: MergeConflictResolver = async (scratch) => {
					await writeFile(join(scratch, 'file.txt'), 'resolved\n');
					await git(scratch, ['add', 'file.txt']);
					await addStagedCopy(scratch, REF);
					await addStagedCopy(scratch, TWO);
					await git(scratch, ['commit', '-q', '--no-edit']);
					return true;
				};
				const session = await seedWorktreeMetadata(projectDir, worktree.dir);

				const finalization = await finalizeRunWorktree({
					exitCode: orchestratorExitCodes.success,
					mergeCheck: { guarded, tip },
					projectDir,
					resolveConflict,
					session,
					worktree,
				});

				expect(finalization.mergeStatus).toBe('refused');
				expect(finalization.overrideExitCode).toBe(
					orchestratorExitCodes.mergeConflictParked,
				);
				expect(finalization.metadataApplied).toBeUndefined();
				expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(live);
				expect(existsSync(worktree.dir)).toBe(true);
				const refused = finalization.landingRefusal?.refused ?? [];
				expect(refused.map(({ origin, path }) => ({ origin, path }))).toEqual([
					{ origin: 'conflict-resolution', path: REF },
					{ origin: 'conflict-resolution', path: TWO },
				]);
				const [merge] = refused;
				expect(merge?.commit).not.toBe(tip);

				const { exitCode, ledger } = await ledgerFor(finalization, 'landing-resolver');
				expect(exitCode).toBe(orchestratorExitCodes.mergeConflictParked);
				expect(ledger.stopReason).toBe('staged_reference_landing_refused');
				expect(ledger.stagedReferenceLandingRefusal).toEqual(refused);
				const summary = String(ledger.summary);
				expect(summary).toContain(
					`${merge?.commit} (conflict resolver's merge) touches ${REF}`,
				);
				expect(summary).toContain(`touches ${TWO}`);
				expect(summary).toContain("conflict resolver's merge commit was discarded");
				expect(summary).not.toContain('drop the staged copy from each run-branch commit');
				expect(summary).not.toContain('resolve the run branch manually');
			} finally {
				await removeTempTree(root);
			}
		},
		slowOrchestratorTestTimeoutMs,
	);

	// Morticia #100136: with canonical diverged, the escaped commit is still read in the direct check,
	// before any fast-forward is tried, so no scratch merge is built to report it a second time.
	test(
		'with canonical diverged, an escaped commit is refused once, as the run branch, before any scratch merge',
		async () => {
			const root = await testTempDir('staged-landing-clean-merge');
			try {
				const { projectDir, worktree } = await projectWithRunWorktree(root);
				const escaped = await commitStagedCopy(worktree.dir, REF);
				await writeFile(join(projectDir, 'other.txt'), 'from canonical\n');
				await git(projectDir, ['add', 'other.txt']);
				await git(projectDir, ['commit', '-q', '-m', 'canonical edit']);
				const live = await git(projectDir, ['rev-parse', 'HEAD']);
				const session = await seedWorktreeMetadata(projectDir, worktree.dir);

				const finalization = await finalizeRunWorktree({
					exitCode: orchestratorExitCodes.success,
					mergeCheck: { guarded, tip: escaped },
					projectDir,
					resolveConflict: async () => {
						throw new Error('the refusal comes before any scratch merge');
					},
					session,
					worktree,
				});

				expect(finalization.mergeStatus).toBe('refused');
				expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(live);
				expect(existsSync(worktree.dir)).toBe(true);
				expect(finalization.landingRefusal?.refused).toEqual([
					{ commit: escaped, origin: 'run-branch', path: REF, status: 'A' },
				]);
				const { ledger } = await ledgerFor(finalization, 'landing-clean-merge');
				const summary = String(ledger.summary);
				expect(summary).toContain(`${escaped} (run branch) touches ${REF} (A)`);
				expect(summary).not.toContain('resolver');
				expect(summary).not.toContain('scratch merge');
			} finally {
				await removeTempTree(root);
			}
		},
		slowOrchestratorTestTimeoutMs,
	);
});
