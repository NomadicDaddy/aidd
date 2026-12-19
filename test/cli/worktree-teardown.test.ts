import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Feature } from '../../shared/src/metadata/features.ts';
import type { WorktreePlan } from '../../shared/src/plan/types.ts';

import { writeKeptPointers } from '../../cli/src/orchestrator/run/kept-pointers.ts';
import { acquireMetadataWriteClaim } from '../../shared/src/metadata/checkout-leases.ts';
import { findKeptWork } from '../../cli/src/orchestrator/run/kept-work.ts';
import { keptWorkNote, recoverySteps } from '../../cli/src/orchestrator/run/kept-work-text.ts';
import { keepRunWork } from '../../cli/src/orchestrator/run/worktree-keep.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { commitFile, git, initProject } from './_helpers/held-run-fixture.ts';

// Removal after a keep: the checkout goes only when it is still the one kept, a failure part way
// keeps what is left, the branch goes only at the checked tip, and the kept work is named to the
// record and to the next run.

const REF = 'refs/aidd/kept/r1';

async function withRun(
	body: (run: { projectDir: string; root: string; worktree: WorktreePlan }) => Promise<void>,
): Promise<void> {
	const root = await testTempDir('aidd-teardown-');
	try {
		const projectDir = await initProject(root);
		const worktree = await createRunWorktree(projectDir, 'r1', { baseDir: join(root, 'wt') });
		if (worktree === null) throw new Error('the run worktree was not created');
		await body({ projectDir, root, worktree });
	} finally {
		await removeTempTree(root);
	}
}

const trailers = (records: string[] = []) => ({
	branch: 'aidd/run-r1',
	keptAt: '2026-12-18T00:00:00Z',
	records,
	runId: 'r1',
	worktree: '',
});

describe('removal proves the checkout is the one kept', () => {
	test('another branch checked out in the directory keeps everything', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'work\n');
			await git(worktree.dir, ['checkout', '-q', '-b', 'elsewhere']);
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({ kind: 'kept' });
			expect(existsSync(worktree.dir)).toBe(true);
			expect(await git(projectDir, ['branch', '--list', worktree.branch])).not.toBe('');
		});
	});

	test('a retry reuses a matching kept ref and completes', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'work\n');
			const first = await keepRunWork(worktree.dir, trailers(), {
				base: worktree.baseSha,
				dir: projectDir,
				ref: worktree.target,
			});
			expect(first.kind).toBe('kept');
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown.kind).toBe('removed');
			expect(teardown.kept?.commit).toBe(first.kind === 'kept' ? first.kept.commit : '');
		});
	});

	test('a retry with a different kept ref keeps the checkout', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'work\n');
			await keepRunWork(worktree.dir, trailers(), {
				base: worktree.baseSha,
				dir: projectDir,
				ref: worktree.target,
			});
			await writeFile(join(worktree.dir, 'file.txt'), 'changed since\n');
			const teardown = await removeRunWorktree(projectDir, worktree);
			expect(teardown).toMatchObject({ kind: 'kept' });
			expect('reason' in teardown ? teardown.reason : '').toContain('a different kept ref');
			expect(existsSync(worktree.dir)).toBe(true);
		});
	});

	// A process whose working directory is inside the checkout stops Windows deleting that folder,
	// so git deletes the files around it and fails: that is partial, never a fall-through delete.
	test.if(process.platform === 'win32')(
		'a removal that stops part way is partial, and the branch and kept work survive',
		async () => {
			await withRun(async ({ projectDir, worktree }) => {
				await mkdir(join(worktree.dir, 'held'));
				await commitFile(worktree.dir, 'held/keep.txt', 'tracked\n');
				await writeFile(join(worktree.dir, 'held', 'keep.txt'), 'uncommitted\n');
				const holder = Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 20000)'], {
					cwd: join(worktree.dir, 'held'),
					stderr: 'ignore',
					stdout: 'ignore',
					windowsHide: true,
				});
				try {
					const teardown = await removeRunWorktree(projectDir, worktree);
					expect(teardown).toMatchObject({ kind: 'partial' });
					expect(teardown.kept?.ref).toBe(REF);
					expect(await git(projectDir, ['branch', '--list', worktree.branch])).not.toBe(
						'',
					);
					expect(existsSync(join(worktree.dir, 'held'))).toBe(true);
				} finally {
					holder.kill();
					await holder.exited;
				}
			});
		},
		30_000,
	);
});

describe('kept work reaches the record and the next run', () => {
	test('the pointer is written under the write claim without changing status', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'work\n');
			const keep = await keepRunWork(worktree.dir, trailers(['rec-1', 'rec-2']), {
				base: worktree.baseSha,
				dir: projectDir,
				ref: worktree.target,
			});
			if (keep.kind !== 'kept') throw new Error('expected kept work');
			const records = new Map<string, Feature>([
				['rec-1', { id: 'rec-1', status: 'in_progress' }],
				['rec-2', { id: 'rec-2', status: 'completed' }],
			]);
			const written: Feature[] = [];
			const claimHeld: boolean[] = [];
			const store = {
				readFeature: async (id: string) => records.get(id)!,
				writeFeature: async (feature: Feature) => {
					// Another claiming writer is refused while the pointer is being written.
					const rival = await acquireMetadataWriteClaim({
						executionDir: projectDir,
						pid: process.pid,
						runId: 'rival',
					});
					claimHeld.push(rival !== 'unneeded' && !rival.acquired);
					written.push(feature);
				},
			};
			const unwritten = await writeKeptPointers(
				store as unknown as Parameters<typeof writeKeptPointers>[0],
				projectDir,
				keep.kept,
			);
			expect(unwritten).toEqual([]);
			expect(claimHeld).toEqual([true]);
			expect(written).toHaveLength(1);
			expect(written[0]?.status).toBe('in_progress');
			expect(written[0]?.blockingContext).toMatchObject({ kept: { ref: REF, runId: 'r1' } });
		});
	});

	test('a claim another writer keeps leaves the record alone and names it for the ledger', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'work\n');
			const keep = await keepRunWork(worktree.dir, trailers(['rec-1']), {
				base: worktree.baseSha,
				dir: projectDir,
				ref: worktree.target,
			});
			if (keep.kind !== 'kept') throw new Error('expected kept work');
			const rival = await acquireMetadataWriteClaim({
				executionDir: projectDir,
				pid: process.pid,
				runId: 'rival',
			});
			if (rival === 'unneeded' || !rival.acquired)
				throw new Error('expected the rival claim');
			const written: Feature[] = [];
			const store = {
				readFeature: async (id: string): Promise<Feature> => ({
					id,
					status: 'in_progress',
				}),
				writeFeature: async (feature: Feature) => {
					written.push(feature);
				},
			};
			try {
				const unwritten = await writeKeptPointers(
					store as unknown as Parameters<typeof writeKeptPointers>[0],
					projectDir,
					keep.kept,
					100,
				);
				expect(unwritten).toEqual(['rec-1']);
				expect(written).toEqual([]);
			} finally {
				await rival.release();
			}
		});
	});

	test('the next run names every kept ref, the matching one in full', async () => {
		await withRun(async ({ projectDir, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'work\n');
			await removeRunWorktree(projectDir, worktree, ['rec-1']);
			const found = await findKeptWork(projectDir);
			const note = keptWorkNote(found, 'rec-1') ?? '';
			expect(note).toContain(`\`${REF}\` holds work an earlier run (r1) left on your record`);
			expect(note).toContain(`git show --stat ${REF}`);
			const other = keptWorkNote(found, 'rec-9') ?? '';
			expect(other).toContain('Other kept work in this project');
			expect(other).not.toContain('left on your record');
		});
	});

	test('the recovery steps rebuild I and W in a scratch checkout and leave main alone', async () => {
		await withRun(async ({ projectDir, root, worktree }) => {
			await writeFile(join(worktree.dir, 'file.txt'), 'staged\n');
			await git(worktree.dir, ['add', '--', 'file.txt']);
			await writeFile(join(worktree.dir, 'file.txt'), 'on disk\n');
			const teardown = await removeRunWorktree(projectDir, worktree);
			if (teardown.kept === undefined) throw new Error('expected kept work');
			await commitFile(projectDir, 'unrelated.txt', 'main moved on\n');
			const mainBefore = await git(projectDir, ['rev-parse', 'main']);
			const scratch = join(root, 'scratch');
			const steps = recoverySteps(teardown.kept).map((step) =>
				step.replaceAll('<scratch-dir>', scratch),
			);
			// Each step is plain git, at most one pipe; run it without a shell, so the test means the
			// same on every platform.
			for (const step of steps) {
				let input: Uint8Array | undefined;
				for (const part of step.split(' | ')) {
					const run = Bun.spawnSync(part.split(' '), { cwd: projectDir, stdin: input });
					expect(run.exitCode).toBe(0);
					input = run.stdout;
				}
			}
			expect(await git(scratch, ['diff', '--cached', '--name-only'])).toBe('file.txt');
			expect(await git(scratch, ['show', ':file.txt'])).toBe('staged');
			// The checkout follows the machine's core.autocrlf, so compare the text, not the endings.
			const onDisk = await Bun.file(join(scratch, 'file.txt')).text();
			expect(onDisk.replaceAll('\r\n', '\n')).toBe('on disk\n');
			expect(await git(projectDir, ['rev-parse', 'main'])).toBe(mainBefore);
			await git(projectDir, ['worktree', 'remove', '--force', scratch]);
		});
	});
});
