import type { RunPlan } from 'aidd-shared/plan/types';

import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { rollbackWorktreeRun } from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { appendLanding } from '../../shared/src/runs/held-runs.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	COMPLETED_AT,
	editPin,
	heldFirstStep,
	HOLD,
	joinStep,
	lockedWorktrees,
	pinNow,
	readRecord,
	recordPath,
	SESSION,
	sessionProject,
	startStep,
	writeLog,
} from './_helpers/held-session-fixture.ts';
import { aidd, dieAt, put } from './_helpers/publishing-fixture.ts';

type Held = Awaited<ReturnType<typeof heldFirstStep>>;

const noRetake = (): Promise<undefined> => Promise.resolve(undefined);

// A held step, a join and a cut-short publication are a few dozen git commands. Alone and
// unloaded, the changed-since refusal took 2.45 s on e834c66d; it hit the runner's 15 s default
// while another aidd run was going (remediation-20261217-short-limit-tests-fail-under-load), so it
// carries over ten times that.
const joinTestTimeoutMs = 60_000;

async function lockAs(held: Held, reason: string): Promise<void> {
	await git(held.projectDir, ['worktree', 'unlock', held.dir]);
	await git(held.projectDir, ['worktree', 'lock', '--reason', reason, held.dir]);
}

describe('joining a held worktree', () => {
	test('works in the same worktree and branch, and names the run on the pin', async () => {
		const held = await heldFirstStep();
		const { worktree } = await joinStep(held.projectDir);
		expect(worktree).toMatchObject({ branch: `aidd/run-${HOLD}`, dir: held.dir, hold: true });
		const pin = await pinNow(held.projectDir);
		expect(pin.owner).toMatchObject({ pid: process.pid, runId: 'run2' });
		expect(pin).toMatchObject({ head: held.head, session: SESSION });
		expect(worktree.baseSha).toBe(pin.base);
		expect(existsSync(join(held.dir, 'first.txt'))).toBe(true);
	});

	test('shows a record the hold parked as completed, and the rest of .aidd as it is now', async () => {
		const held = await heldFirstStep();
		expect(await readRecord(held.projectDir, 'one')).toMatchObject({
			blockingContext: { held: { completedAt: COMPLETED_AT, shippedVersion: '1.2.3' } },
			status: 'waiting_approval',
		});
		await put(held.dir, 'left-behind.md', 'from step one\n');
		await put(held.projectDir, 'notes.md', 'written between the steps\n');
		await joinStep(held.projectDir);
		const seen = await readRecord(held.dir, 'one');
		expect(seen).toMatchObject({
			completedAt: COMPLETED_AT,
			passes: true,
			shippedVersion: '1.2.3',
			status: 'completed',
		});
		expect(seen['blockingContext']).toBeUndefined();
		expect(await readFile(aidd(held.dir, 'notes.md'), 'utf8')).toContain('between the steps');
		expect(existsSync(aidd(held.dir, 'left-behind.md'))).toBe(false);
		expect(existsSync(aidd(held.dir, 'iterations/001.log'))).toBe(false);
		expect((await readRecord(held.projectDir, 'one'))['status']).toBe('waiting_approval');
	});

	test('an owner whose process is gone does not stop a join', async () => {
		const held = await heldFirstStep();
		await editPin(held.projectDir, { owner: { pid: 2 ** 30, runId: 'dead' } });
		await joinStep(held.projectDir);
		expect((await pinNow(held.projectDir)).owner?.runId).toBe('run2');
	});

	// Each leaves the pin, the worktree and the records exactly as they were.
	const refusals: [string, (held: Held) => Promise<unknown>, string][] = [
		[
			'landed',
			({ head, projectDir }) =>
				appendLanding(projectDir, {
					at: COMPLETED_AT,
					head,
					previousTip: head,
					ref: 'refs/heads/main',
					runId: HOLD,
				}),
			'already landed',
		],
		[
			'being landed',
			async ({ projectDir }) => {
				const dir = join(projectDir, '.git', 'aidd', 'land');
				await mkdir(dir, { recursive: true });
				await writeFile(join(dir, `${HOLD}.json`), '{}');
			},
			'a landing of it has started',
		],
		[
			'closed by a person',
			({ projectDir }) =>
				editPin(projectDir, { closedBy: { at: COMPLETED_AT, reason: 'web is gone' } }),
			'its session was closed (web is gone)',
		],
		[
			'open to another session',
			({ projectDir }) => editPin(projectDir, { session: 'other' }),
			'open to session other, not session-1',
		],
		[
			'open to no session',
			({ projectDir }) => editPin(projectDir, { session: undefined }),
			'open to session none',
		],
		[
			'in use by a live run',
			({ projectDir }) => editPin(projectDir, { owner: { pid: process.pid, runId: 'busy' } }),
			'run busy is working in it',
		],
		[
			'on another branch',
			({ dir }) => git(dir, ['switch', '-c', 'elsewhere']),
			`as a worktree on aidd/run-${HOLD}`,
		],
		[
			'unlocked',
			({ dir, projectDir }) => git(projectDir, ['worktree', 'unlock', dir]),
			"does not carry this hold's lock",
		],
		['locked by someone else', (held) => lockAs(held, 'mine'), "this hold's lock"],
		[
			'past its pinned head',
			({ dir }) => commitFile(dir, 'unpublished.txt', 'x\n'),
			'not the held head',
		],
		[
			'dirty',
			({ dir }) => writeFile(join(dir, 'loose.ts'), 'x\n'),
			'uncommitted source changes',
		],
		[
			'holding a log nobody copied',
			({ dir }) => writeLog(dir, '002.log', 'x\n'),
			'iteration files 002.log were never copied',
		],
		[
			'holding a log changed since its copy',
			({ dir }) => writeLog(dir, '001.log', 'more\n'),
			'iteration files 001.log were never copied',
		],
	];
	test.each(refusals)('refuses a hold that is %s', async (_name, change, reason) => {
		const held = await heldFirstStep();
		await change(held);
		const before = await Promise.all([
			readFile(join(held.projectDir, '.git', 'aidd', 'held', `${HOLD}.json`), 'utf8'),
			readFile(aidd(held.projectDir, recordPath('one')), 'utf8'),
			readFile(aidd(held.dir, recordPath('one')), 'utf8'),
			readFile(aidd(held.dir, 'iterations/001.log'), 'utf8'),
		]);
		const plan = { mode: 'coding', projectDir: held.projectDir } as RunPlan;
		await expect(joinStep(held.projectDir, 'run2', { plan })).rejects.toThrow(reason);
		expect(plan.worktree).toBeUndefined();
		const after = await Promise.all([
			readFile(join(held.projectDir, '.git', 'aidd', 'held', `${HOLD}.json`), 'utf8'),
			readFile(aidd(held.projectDir, recordPath('one')), 'utf8'),
			readFile(aidd(held.dir, recordPath('one')), 'utf8'),
			readFile(aidd(held.dir, 'iterations/001.log'), 'utf8'),
		]);
		expect(after).toEqual(before);
	});

	test('refuses a run that was never held, and a mode that cannot hold', async () => {
		const projectDir = await sessionProject();
		await expect(joinStep(projectDir)).rejects.toThrow('it has no held pin');
		await expect(startStep(projectDir, 'a', { mode: 'todo' })).rejects.toThrow(
			'this is a todo run',
		);
	});

	test('finishes a publication that was cut short, then joins at its head', async () => {
		const held = await heldFirstStep();
		const step = await joinStep(held.projectDir);
		const head = await commitFile(held.dir, 'second.txt', 'second\n');
		expect((await step.finish(0, { seam: dieAt('journal') })).mergeStatus).toBe('withheld');
		expect((await pinNow(held.projectDir)).head).toBe(held.head);
		await joinStep(held.projectDir, 'run3');
		const pin = await pinNow(held.projectDir);
		expect(pin).toMatchObject({ head, owner: { runId: 'run3' } });
		expect(await readRecord(held.projectDir, 'one')).toMatchObject({
			blockingContext: { held: { head } },
		});
	});

	test(
		'refuses when a file of the cut-short publication changed since',
		async () => {
			const held = await heldFirstStep();
			const step = await joinStep(held.projectDir);
			await commitFile(held.dir, 'second.txt', 'second\n');
			await step.finish(0, { seam: dieAt('journal') });
			await put(held.projectDir, recordPath('one'), '{"id":"one","status":"backlog"}\n');
			await expect(joinStep(held.projectDir, 'run3')).rejects.toThrow(
				`${recordPath('one')} changed since; once pipeline session ${SESSION} has ended, land run ${HOLD} to settle it`,
			);
			expect((await pinNow(held.projectDir)).head).toBe(held.head);
		},
		joinTestTimeoutMs,
	);
});

describe('a joined run that throws', () => {
	test('keeps the worktree, branch and lock, copies its logs and leaves the pin', async () => {
		const held = await heldFirstStep();
		const before = await pinNow(held.projectDir);
		const { plan } = await joinStep(held.projectDir);
		await writeLog(held.dir, '001.log', 'second step\n');
		await rollbackWorktreeRun(plan, noRetake);
		expect(existsSync(held.dir)).toBe(true);
		expect(await lockedWorktrees(held.projectDir)).toBe(1);
		expect(await git(held.projectDir, ['rev-parse', `aidd/run-${HOLD}`])).toBe(held.head);
		expect(await pinNow(held.projectDir)).toEqual(before);
		const copied = await readFile(aidd(held.projectDir, 'iterations/002.log'), 'utf8');
		expect(copied).toBe('second step\n');
	});

	test('a failure while seeding still leaves the hold joined to nobody', async () => {
		const held = await heldFirstStep();
		// Seeding a file over a folder of the same name fails after the pin names this run.
		await removeTempTree(join(held.dir, '.aidd', 'iterations'));
		await put(held.projectDir, 'clash', 'a file\n');
		await mkdir(join(held.dir, '.aidd', 'clash'), { recursive: true });
		const plan = { mode: 'coding', projectDir: held.projectDir } as RunPlan;
		await expect(joinStep(held.projectDir, 'run2', { plan })).rejects.toThrow();
		expect(plan.worktree?.joined?.owner?.runId).toBe('run2');
		await rollbackWorktreeRun(plan, noRetake);
		expect((await pinNow(held.projectDir)).owner).toBeUndefined();
		expect(existsSync(held.dir)).toBe(true);
	});
});
