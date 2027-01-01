import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { applyLanding } from '../../cli/src/orchestrator/land/land-apply.ts';
import { acquireCheckoutLease } from '../../shared/src/metadata/checkout-leases.ts';
import { openHoldTo } from '../../shared/src/runs/held-open.ts';
import { closeSessionHold, readSessionHold } from '../../shared/src/runs/held-session.ts';
import { journalPath, removeJournal, writeJournal } from '../../shared/src/runs/land-journal.ts';
import { commitFile, git } from '../cli/_helpers/held-run-fixture.ts';
import {
	editPin,
	heldFirstStep,
	HOLD,
	joinStep,
	pinNow,
	SESSION,
} from '../cli/_helpers/held-session-fixture.ts';

// Opening the held work of an ended session to one more session.

const NEXT = 'session-2';

/** The held work of a session that has ended. */
async function ended() {
	const held = await heldFirstStep();
	expect(await closeSessionHold(held.projectDir, SESSION)).toBe('closed');
	const open = (sessionId = NEXT, head = held.head) =>
		openHoldTo({ head, projectDir: held.projectDir, runId: HOLD, sessionId });
	const land = async () => {
		const tip = await git(held.projectDir, ['rev-parse', 'refs/heads/main']);
		const expectRef = { ref: 'refs/heads/main', tip };
		return applyLanding({
			expectHead: held.head,
			expectRef,
			projectDir: held.projectDir,
			runId: HOLD,
		});
	};
	return { ...held, land, open };
}

type Ended = Awaited<ReturnType<typeof ended>>;

/** Opening is refused with this word, and the pin is as it was. */
async function expectRefused({ open, projectDir }: Ended, refusal: string, head?: string) {
	const before = await pinNow(projectDir);
	expect(await open(NEXT, head)).toMatchObject({ refusal });
	expect(await pinNow(projectDir)).toEqual(before);
}

describe('opening ended held work', () => {
	test('lets the new session go on in the same copy, and each round is kept', async () => {
		const { dir, head, open, projectDir } = await ended();
		expect(await open()).toMatchObject({ pin: { head, session: NEXT } });
		expect(await readSessionHold(projectDir, NEXT)).toMatchObject({ kind: 'open' });

		const step = await joinStep(projectDir, 'run2', { holdSession: NEXT });
		expect(step.worktree.dir).toBe(dir);
		const next = await commitFile(dir, 'second.txt', 'second\n');
		expect((await step.finish()).mergeStatus).toBe('held');
		expect(await closeSessionHold(projectDir, NEXT)).toBe('closed');

		const pin = await pinNow(projectDir);
		expect(pin.head).toBe(next);
		expect(pin.session).toBeUndefined();
		expect(pin.rounds).toMatchObject([{ head, session: NEXT }]);
		expect(await open('session-3', next)).toMatchObject({
			pin: { rounds: [{ session: NEXT }, { head: next, session: 'session-3' }] },
		});
	}, 60_000);

	test('a run that starts after its session was given up joins nothing', async () => {
		const { land, open, projectDir } = await ended();
		await open();
		expect(await closeSessionHold(projectDir, NEXT)).toBe('closed');
		await expect(joinStep(projectDir, 'late', { holdSession: NEXT })).rejects.toThrow(
			'it is open to session none',
		);
		expect((await land()).ok).toBe(true);
	}, 60_000);

	test('of two at once, exactly one gets it', async () => {
		const { open, projectDir } = await ended();
		const both = await Promise.all([open('a'), open('b')]);
		expect(both.filter((one) => 'pin' in one)).toHaveLength(1);
		expect((await pinNow(projectDir)).rounds).toHaveLength(1);
	}, 60_000);

	test('against a landing at the same time, exactly one wins', async () => {
		const { land, open, projectDir } = await ended();
		const [opened, landed] = await Promise.all([open(), land()]);
		expect('pin' in opened).toBe(!landed.ok);
		if (landed.ok) return;
		expect((await land()).ok).toBe(false);
		expect((await pinNow(projectDir)).session).toBe(NEXT);
	}, 60_000);
});

describe('opening is refused, and changes nothing,', () => {
	test('for another version, and when the copy has moved', async () => {
		const held = await ended();
		await expectRefused(held, 'work-moved', 'f'.repeat(40));
		await commitFile(held.dir, 'more.txt', 'more\n');
		await expectRefused(held, 'work-moved');
	}, 60_000);

	test('while the copy has changes nobody committed', async () => {
		const held = await ended();
		await writeFile(join(held.dir, 'half.txt'), 'half\n');
		await expectRefused(held, 'unsaved');
	}, 60_000);

	test('while another session has it, a person closed it, or a run works in it', async () => {
		const held = await ended();
		await editPin(held.projectDir, { owner: { pid: process.pid, runId: 'busy' } });
		await expectRefused(held, 'busy');
		await editPin(held.projectDir, { owner: undefined, session: 'other' });
		await expectRefused(held, 'session-open');
		const closedBy = { at: '2026-12-31T10:00:00.000Z', reason: 'enough' };
		await editPin(held.projectDir, { closedBy, session: undefined });
		await expectRefused(held, 'session-open');
	}, 60_000);

	test('while somebody has the checkout', async () => {
		const held = await ended();
		const lease = await acquireCheckoutLease({
			executionDir: held.projectDir,
			pid: process.pid,
			runId: 'other',
		});
		await expectRefused(held, 'busy');
		if (lease.acquired) await lease.release();
		expect(await held.open()).toHaveProperty('pin');
	}, 60_000);

	test('once a landing has started or is done', async () => {
		const held = await ended();
		const path = (await journalPath(held.projectDir, HOLD)) ?? '';
		await writeJournal(path, {
			head: held.head,
			headTree: 'x',
			phase: 'prepared',
			previousTip: 'x',
			previousTree: 'x',
			ref: 'refs/heads/main',
			runId: HOLD,
			startedAt: '2026-12-31T10:00:00.000Z',
		});
		await expectRefused(held, 'landed');
		await removeJournal(path);
		expect((await held.land()).ok).toBe(true);
		expect(await held.open()).toMatchObject({ refusal: 'landed' });
	}, 60_000);
});
