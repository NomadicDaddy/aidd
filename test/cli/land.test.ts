import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { applyLanding } from '../../cli/src/orchestrator/land/land-apply.ts';
import { checkLanding } from '../../cli/src/orchestrator/land/land-check.ts';
import { cleanUpLanding } from '../../cli/src/orchestrator/land/land-cleanup.ts';
import { journalPath } from '../../cli/src/orchestrator/land/land-journal.ts';
import { writeHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import { readLandings } from '../../shared/src/runs/held-runs.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { commitFile, git, type HeldRunFixture, makeHeldRun } from './_helpers/held-run-fixture.ts';

async function mainTip(projectDir: string): Promise<string> {
	return git(projectDir, ['rev-parse', 'refs/heads/main']);
}

async function apply(fixture: HeldRunFixture, tip?: string, ref = 'refs/heads/main') {
	const { pin, projectDir } = fixture;
	const expectRef = { ref, tip: tip ?? (await mainTip(projectDir)) };
	return applyLanding({ expectHead: pin.head, expectRef, projectDir, runId: pin.runId });
}

async function withFixture(
	body: (fixture: HeldRunFixture) => Promise<void>,
	options: { guarded?: string[] } = {},
): Promise<void> {
	const fixture = await makeHeldRun('held1', options);
	try {
		await body(fixture);
	} finally {
		await removeTempTree(fixture.root);
	}
}

describe('aidd land', () => {
	test('lands the reviewed head on an unmoved main, records it once and cleans up', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			const base = await mainTip(projectDir);
			const check = await checkLanding(projectDir, pin);
			expect(check.ok).toBe(true);
			expect(check.lines.join('\n')).toContain(
				`--apply --head ${pin.head} --expect-ref refs/heads/main=${base}`,
			);
			const report = await apply(fixture, base);
			expect(report.ok).toBe(true);
			expect(await mainTip(projectDir)).toBe(pin.head);
			expect((await readFile(join(projectDir, 'held.txt'), 'utf8')).trimEnd()).toBe(
				'held work',
			);
			expect(await git(projectDir, ['status', '--porcelain'])).toBe('');
			const landings = await readLandings(projectDir);
			expect(landings).toEqual([
				expect.objectContaining({
					head: pin.head,
					previousTip: base,
					ref: 'refs/heads/main',
				}),
			]);
			expect(existsSync(pin.dir)).toBe(false);
			expect(await git(projectDir, ['branch', '--list', pin.branch])).toBe('');
			expect(existsSync((await journalPath(projectDir, pin.runId)) ?? '')).toBe(false);
			// A second apply reports it landed and changes nothing.
			const again = await apply(fixture, pin.head);
			expect(again.lines[0]).toContain('already landed');
			expect(await readLandings(projectDir)).toHaveLength(1);
		});
	});

	test('lands only the remaining commits when main advanced to an ancestor of the head', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			const first = pin.head;
			const head = await commitFile(pin.dir, 'second.txt', 'two\n');
			const advanced = { ...fixture, pin: { ...pin, head } };
			await writeHeldPinFile(projectDir, advanced.pin);
			await git(projectDir, ['merge', '--ff-only', first]);
			const check = await checkLanding(projectDir, advanced.pin);
			expect(check.lines.join('\n')).toContain('1 commit(s) would land');
			expect((await apply(advanced, first)).ok).toBe(true);
			expect(await mainTip(projectDir)).toBe(head);
		});
	});

	test('refuses when main moved off the branch, at check and at apply', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			const moved = await commitFile(projectDir, 'other.txt', 'other\n');
			const check = await checkLanding(projectDir, pin);
			expect(check.ok).toBe(false);
			expect(check.lines.join('\n')).toContain('no longer an ancestor');
			const report = await apply(fixture, moved);
			expect(report.ok).toBe(false);
			expect(await mainTip(projectDir)).toBe(moved);
			expect(await readLandings(projectDir)).toEqual([]);
		});
	});

	test('refuses a commit touching a guarded path, with main unchanged', async () => {
		await withFixture(
			async (fixture) => {
				const { pin, projectDir } = fixture;
				const base = await mainTip(projectDir);
				expect((await checkLanding(projectDir, pin)).lines.join('\n')).toContain(
					'held.txt',
				);
				expect((await apply(fixture, base)).ok).toBe(false);
				expect(await mainTip(projectDir)).toBe(base);
			},
			{ guarded: ['held.txt'] },
		);
	});

	test('refuses a destination switched, or a tip changed, between check and apply', async () => {
		await withFixture(async (fixture) => {
			const { projectDir } = fixture;
			const base = await mainTip(projectDir);
			await git(projectDir, ['switch', '-c', 'other']);
			const switched = await apply(fixture, base);
			expect(switched.ok).toBe(false);
			expect(switched.lines[0]).toContain('refs/heads/other');
			await git(projectDir, ['switch', 'main']);
			const stale = await apply(fixture, '0'.repeat(40));
			expect(stale.ok).toBe(false);
			expect(await mainTip(projectDir)).toBe(base);
		});
	});

	test('refuses a dirty project checkout and a branch moved after the review', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			const base = await mainTip(projectDir);
			await writeFile(join(projectDir, 'stray.txt'), 'operator file\n');
			expect((await apply(fixture, base)).lines[0]).toContain('dirty');
			await git(projectDir, ['clean', '-f', '--', 'stray.txt']);
			await commitFile(pin.dir, 'later.txt', 'after review\n');
			const moved = await apply(fixture, base);
			expect(moved.ok).toBe(false);
			expect(moved.lines[0]).toContain('the branch moved after the review');
			expect(await mainTip(projectDir)).toBe(base);
		});
	});

	test('refuses when main is already at the head with no journal, recording nothing', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			await git(projectDir, ['merge', '--ff-only', pin.head]);
			const report = await apply(fixture, pin.head);
			expect(report.ok).toBe(false);
			expect(report.lines[0]).toContain('not through aidd land; nothing recorded');
			expect(await readLandings(projectDir)).toEqual([]);
			expect(existsSync(pin.dir)).toBe(true);
		});
	});

	test('keeps a dirty held worktree and its branch after landing', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			await writeFile(join(pin.dir, 'scratch.txt'), 'left behind\n');
			const report = await apply(fixture);
			expect(report.ok).toBe(true);
			expect(report.lines.join('\n')).toContain(`kept worktree ${pin.dir}`);
			expect(await mainTip(projectDir)).toBe(pin.head);
			expect(existsSync(pin.dir)).toBe(true);
			expect(await git(projectDir, ['rev-parse', pin.branch])).toBe(pin.head);
			// Kept locked, so the reaper's lock guard still holds.
			expect(await git(projectDir, ['worktree', 'list', '--porcelain'])).toContain('locked');
			expect(existsSync((await journalPath(projectDir, pin.runId)) ?? '')).toBe(false);
		});
	});

	/** Restore points of the held run, of a run whose id starts the same, and a kept ref. */
	async function addRestorePoints({ pin, projectDir }: HeldRunFixture): Promise<string[]> {
		const others = [`refs/aidd-checkpoints/${pin.runId}0/iter-0`, 'refs/aidd/kept/run_other'];
		const own = [0, 1].map((n) => `refs/aidd-checkpoints/${pin.runId}/iter-${n}`);
		for (const ref of [...own, ...others]) await git(projectDir, ['update-ref', ref, pin.head]);
		return others;
	}

	async function aiddRefs(projectDir: string): Promise<string[]> {
		const refs = ['refs/aidd', 'refs/aidd-checkpoints'];
		const listed = await git(projectDir, ['for-each-ref', '--format=%(refname)', ...refs]);
		return listed.split(/\r?\n/).filter(Boolean).sort();
	}

	test("deletes the run's restore points with its worktree, and no other run's", async () => {
		await withFixture(async (fixture) => {
			const others = await addRestorePoints(fixture);
			expect((await apply(fixture)).ok).toBe(true);
			expect(await aiddRefs(fixture.projectDir)).toEqual([...others].sort());
		});
	});

	test('deletes them when the worktree was already gone', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			const others = await addRestorePoints(fixture);
			await git(projectDir, ['worktree', 'unlock', pin.dir]);
			await git(projectDir, ['worktree', 'remove', '--force', pin.dir]);
			const lines = await cleanUpLanding(projectDir, pin);
			expect(lines.join('\n')).toContain('was already gone');
			expect(await aiddRefs(projectDir)).toEqual([...others].sort());
		});
	});

	test("never deletes another run's when the pin's run id is empty", async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			const own = `refs/aidd-checkpoints/${pin.runId}/iter-0`;
			const others = await addRestorePoints(fixture);
			await git(projectDir, ['worktree', 'unlock', pin.dir]);
			await git(projectDir, ['worktree', 'remove', '--force', pin.dir]);
			await cleanUpLanding(projectDir, { ...pin, runId: '' });
			expect(await aiddRefs(projectDir)).toEqual(expect.arrayContaining([own, ...others]));
		});
	});

	test('keeps them with a worktree it keeps', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			await addRestorePoints(fixture);
			await writeFile(join(pin.dir, 'held.txt'), 'edited after review\n');
			const report = await apply(fixture);
			expect(report.lines.join('\n')).toContain(`kept worktree ${pin.dir}`);
			expect(await aiddRefs(projectDir)).toHaveLength(4);
		});
	});

	test('cleanup keeps a branch that moved past the landed head', async () => {
		await withFixture(async (fixture) => {
			const { pin, projectDir } = fixture;
			await git(projectDir, ['worktree', 'unlock', pin.dir]);
			await git(projectDir, ['worktree', 'remove', '--force', pin.dir]);
			const moved = await commitFile(projectDir, 'x.txt', 'x\n');
			await git(projectDir, ['update-ref', `refs/heads/${pin.branch}`, moved]);
			const lines = await cleanUpLanding(projectDir, pin);
			expect(lines).toContain(`kept branch ${pin.branch}: it moved to ${moved}`);
		});
	});
});
