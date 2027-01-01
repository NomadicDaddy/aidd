import { describe, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { readRecordTexts } from '../../shared/src/runs/held-record-texts.ts';
import { orchestratorExitCodes } from '../../shared/src/orchestrator/result.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	editPin,
	heldFirstStep,
	HOLD,
	joinStep,
	lockedWorktrees,
	pinNow,
	readRecord,
	record,
	recordPath,
	SESSION,
	sessionProject,
	startStep,
	writeLog,
} from './_helpers/held-session-fixture.ts';
import { aidd, dieAt, land, put } from './_helpers/publishing-fixture.ts';

const { flailing, mergeConflictParked } = orchestratorExitCodes;

/** Step one held, and step two joined to it. */
async function joined(request: Parameters<typeof joinStep>[2] = {}) {
	const held = await heldFirstStep();
	const before = await pinNow(held.projectDir);
	return { ...held, before, step: await joinStep(held.projectDir, 'run2', request) };
}

/** The hold is as step one left it: pin, parked record, lock and worktree. */
async function expectUntouched({ before, dir, projectDir }: Awaited<ReturnType<typeof joined>>) {
	expect(await pinNow(projectDir)).toEqual(before);
	expect(await readRecord(projectDir, 'one')).toMatchObject({
		blockingContext: { held: { head: before.head } },
		status: 'blocked',
	});
	expect(await lockedWorktrees(projectDir)).toBe(1);
	expect(existsSync(dir)).toBe(true);
}

describe('a step that adds to the hold', () => {
	test('new commits move the pin, and every parked record names the new head', async () => {
		const { before, dir, head: first, projectDir, step } = await joined();
		const main = await git(projectDir, ['rev-parse', 'main']);
		const head = await commitFile(dir, 'second.txt', 'second\n');
		await put(dir, recordPath('two'), record('two', 'completed'));
		await writeLog(dir, '001.log', 'second step\n');
		const result = await step.finish();
		expect(result).toMatchObject({
			mergeStatus: 'held',
			overrideExitCode: mergeConflictParked,
		});
		const pin = await pinNow(projectDir);
		expect(pin).toMatchObject({ base: before.base, head, runId: HOLD, session: SESSION });
		expect(pin.owner).toBeUndefined();
		expect(result.held).toEqual(pin);
		for (const id of ['one', 'two']) {
			const parked = await readRecord(projectDir, id);
			expect(parked).toMatchObject({
				blockingContext: { held: { head, runId: HOLD } },
				status: 'blocked',
			});
			expect(JSON.stringify(parked)).not.toContain(first);
		}
		expect(await git(projectDir, ['rev-parse', 'main'])).toBe(main);
		expect(await lockedWorktrees(projectDir)).toBe(1);
		const logs = ['001', '002'].map((name) =>
			readFile(aidd(projectDir, `iterations/${name}.log`), 'utf8'),
		);
		expect(await Promise.all(logs)).toEqual(['first step\n', 'second step\n']);
	});

	test('a record change with no commit is held at the same head', async () => {
		const { dir, head, projectDir, step } = await joined({ mode: 'directive' });
		await put(dir, recordPath('two'), record('two', 'completed'));
		expect((await step.finish()).mergeStatus).toBe('held');
		expect((await pinNow(projectDir)).head).toBe(head);
		expect((await readRecord(projectDir, 'two'))['status']).toBe('blocked');
	});

	test('a record reopened by validate goes back reopened', async () => {
		const { dir, projectDir, step } = await joined({ mode: 'validate' });
		await put(dir, recordPath('one'), record('one', 'in_progress'));
		expect((await step.finish()).mergeStatus).toBe('held');
		const reopened = await readRecord(projectDir, 'one');
		expect(reopened['status']).toBe('in_progress');
		expect(reopened['blockingContext']).toBeUndefined();
	});

	test('a flailing step with commits is held and keeps its exit code', async () => {
		const { dir, projectDir, step } = await joined();
		const head = await commitFile(dir, 'second.txt', 'second\n');
		const result = await step.finish(flailing);
		expect(result.mergeStatus).toBe('held');
		expect(result.overrideExitCode).toBeUndefined();
		expect((await pinNow(projectDir)).head).toBe(head);
	});

	test('nothing new leaves the hold where it was, and the next step can still join', async () => {
		const { dir, head, projectDir, step } = await joined();
		await writeLog(dir, '001.log', 'looked around\n');
		const result = await step.finish();
		expect(result.mergeStatus).toBe('noop');
		expect(result.overrideExitCode).toBeUndefined();
		expect(await pinNow(projectDir)).toMatchObject({ head, session: SESSION });
		expect((await readRecord(projectDir, 'one'))['status']).toBe('blocked');
		const next = await joinStep(projectDir, 'run3');
		expect(next.worktree.dir).toBe(dir);
	});
});

describe('a step that stopped to ask a person', () => {
	test('leaves what it committed in the hold, although it failed', async () => {
		const { dir, projectDir, step } = await joined({ mode: 'directive' });
		const head = await commitFile(dir, 'half.txt', 'half\n');
		await put(dir, recordPath('one'), record('one', 'in_progress'));
		const result = await step.finish(1, { asks: true });
		expect(result.mergeStatus).toBe('held');
		expect(result.overrideExitCode).toBeUndefined();
		const pin = await pinNow(projectDir);
		expect(pin).toMatchObject({ head, session: SESSION });
		expect(pin.owner).toBeUndefined();
		expect((await readRecord(projectDir, 'one'))['status']).toBe('in_progress');
	});

	test('leaves the hold alone when it committed nothing, or left files unsaved', async () => {
		const state = await joined({ mode: 'directive' });
		const expectSameHead = async (): Promise<void> =>
			expect((await pinNow(state.projectDir)).head).toBe(state.before.head);
		expect((await state.step.finish(1, { asks: true })).mergeStatus).toBe('noop');
		await expectSameHead();
		const next = await joinStep(state.projectDir, 'run3', { mode: 'directive' });
		await writeFile(join(state.dir, 'loose.ts'), 'x\n');
		const result = await next.finish(1, { asks: true });
		expect(result).toMatchObject({ mergeStatus: 'withheld' });
		expect(result.overrideExitCode).toBeUndefined();
		await expectSameHead();
	});

	test('holds its commits when it is the first', async () => {
		const projectDir = await sessionProject();
		const step = await startStep(projectDir, HOLD, { mode: 'directive' });
		const head = await commitFile(step.worktree.dir, 'half.txt', 'half\n');
		expect((await step.finish(1, { asks: true })).mergeStatus).toBe('held');
		expect(await pinNow(projectDir)).toMatchObject({ head, session: SESSION });
	});
});

describe('a step that does not add to the hold', () => {
	test('a failed step keeps what it left, without moving the pin or discarding the branch', async () => {
		const state = await joined();
		const { dir, projectDir, step } = state;
		const head = await commitFile(dir, 'half.txt', 'half\n');
		await put(dir, recordPath('two'), record('two', 'completed'));
		await writeLog(dir, '001.log', 'failed step\n');
		const result = await step.finish(1);
		expect(result).toMatchObject({ evidenceFiles: 1, mergeStatus: 'withheld' });
		expect(result.overrideExitCode).toBeUndefined();
		await expectUntouched(state);
		expect(await git(dir, ['rev-parse', 'HEAD'])).toBe(head);
		expect((await readRecord(projectDir, 'two'))['status']).toBe('in_progress');
	});

	const withheld: [string, (dir: string, projectDir: string) => Promise<unknown>, string][] = [
		[
			'uncommitted source',
			(dir) => writeFile(join(dir, 'loose.ts'), 'x\n'),
			'uncommitted source changes',
		],
		[
			'a deleted parked record',
			(dir) => rm(aidd(dir, recordPath('one'))),
			`deleted ${recordPath('one')}, which this hold parked`,
		],
		[
			'a branch that dropped held commits',
			async (dir) => {
				await git(dir, ['reset', '--hard', 'HEAD~1']);
				await commitFile(dir, 'instead.txt', 'x\n');
			},
			'no longer contains the held head',
		],
		[
			'a record changed on both sides',
			async (dir, projectDir) => {
				await commitFile(dir, 'second.txt', 'second\n');
				await put(dir, recordPath('two'), record('two', 'completed'));
				await put(projectDir, recordPath('two'), record('two', 'deferred'));
			},
			'a metadata conflict',
		],
		[
			'evidence that could not be copied',
			async (dir, projectDir) => {
				await commitFile(dir, 'second.txt', 'second\n');
				await writeLog(dir, '001.log', 'second step\n');
				await rm(aidd(projectDir, 'iterations/001.log'));
				await removeTempTree(aidd(projectDir, 'iterations'));
				await put(projectDir, 'iterations', 'a file in the way\n');
			},
			'its evidence copy failed',
		],
	];
	test.each(withheld)('%s withholds the step', async (_name, change, reason) => {
		const state = await joined();
		await change(state.dir, state.projectDir);
		const result = await state.step.finish();
		expect(result).toMatchObject({
			mergeStatus: 'withheld',
			overrideExitCode: mergeConflictParked,
		});
		expect(result.withheldReason).toContain(reason);
		await expectUntouched(state);
	});

	test('a step that publishes nothing leaves the kept record texts as they were', async () => {
		const { dir, projectDir, step } = await joined({ mode: 'directive' });
		const path = recordPath('two');
		const texts = await readRecordTexts(projectDir, HOLD);
		await put(dir, path, record('two', 'completed'));
		// Someone else's edit lands once the journal is written, before the first record is.
		const seam = (at: string): void => {
			if (at === 'journal') writeFileSync(aidd(projectDir, path), record('two', 'deferred'));
		};
		const result = await step.finish(0, { seam });
		expect(result.metadataConflict).toEqual([path]);
		expect(await readRecordTexts(projectDir, HOLD)).toEqual(texts);
	});

	test('a commit to a path an earlier step guarded is refused, though this step guards none', async () => {
		const held = await heldFirstStep();
		await editPin(held.projectDir, { guarded: ['ref.md'] });
		const step = await joinStep(held.projectDir, 'run2', { mode: 'validate' });
		await commitFile(held.dir, 'ref.md', 'x\n');
		const result = await step.finish();
		expect(result.mergeStatus).toBe('refused');
		expect((await pinNow(held.projectDir)).head).toBe(held.head);
	});

	test('a run the pin no longer names publishes nothing', async () => {
		const { dir, head, projectDir, step } = await joined();
		await editPin(projectDir, { owner: { pid: process.pid, runId: 'another' } });
		await commitFile(dir, 'second.txt', 'second\n');
		const result = await step.finish();
		expect(result.withheldReason).toContain('no longer names this run');
		expect(await pinNow(projectDir)).toMatchObject({ head, owner: { runId: 'another' } });
	});
});

describe('a joined step whose publication is cut short', () => {
	// `file` 1 is written, 2 not; after `pin` only the journal is left.
	test.each([
		['journal', 1],
		['file', 1],
		['file', 2],
		['pin', 1],
	] as const)('at %s %i is finished by the land that follows', async (at, nth) => {
		const { before, dir, projectDir, step } = await joined();
		const head = await commitFile(dir, 'second.txt', 'second\n');
		await put(dir, recordPath('two'), record('two', 'completed'));
		const result = await step.finish(0, { seam: dieAt(at, nth) });
		expect(result.mergeStatus).toBe('withheld');
		expect(result.withheldReason).toContain(`died at ${at} ${nth}`);
		// The session may still add to the hold, so the reason names no land command.
		expect(result.withheldReason).toContain(
			`once pipeline session ${SESSION} has ended, land run`,
		);
		expect(result.withheldReason).not.toContain('aidd land');
		expect(await lockedWorktrees(projectDir)).toBe(1);
		const fixture = { pin: { ...before, head }, projectDir, root: '' };
		const refused = await land(fixture);
		expect(refused.ok).toBe(false);
		expect(refused.lines.join('\n')).toContain(`pipeline session ${SESSION} may still add`);
		expect(await pinNow(projectDir)).toMatchObject({ head, session: SESSION });
		for (const id of ['one', 'two'])
			expect(await readRecord(projectDir, id)).toMatchObject({
				blockingContext: { held: { head } },
			});
	});

	test('with only a record change, the journal still counts as unfinished', async () => {
		const { before, dir, projectDir, step } = await joined({ mode: 'directive' });
		await put(dir, recordPath('two'), record('two', 'completed'));
		await writeLog(dir, '001.log', 'first step\n');
		await step.finish(0, { seam: dieAt('journal') });
		await land({ pin: before, projectDir, root: '' });
		expect((await readRecord(projectDir, 'two'))['status']).toBe('blocked');
	});
});
