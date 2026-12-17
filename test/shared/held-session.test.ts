import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describeHeldBranch } from '../../shared/src/runs/held-branch.ts';
import { readHeldPinFile, writeHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import {
	closeSessionHold,
	heldWorktrees,
	readSessionHold,
	sessionPin,
} from '../../shared/src/runs/held-session.ts';
import { commitFile, git } from '../cli/_helpers/held-run-fixture.ts';
import {
	heldFirstStep,
	HOLD,
	pinNow,
	SESSION,
	sessionProject,
} from '../cli/_helpers/held-session-fixture.ts';
import { aidd, dieAt, publishing, RECORD } from '../cli/_helpers/publishing-fixture.ts';

// What the web app reads about, and does to, the hold a pipeline session works on.

describe("a session's hold", () => {
	test('is none, then open, then ended once a person closes it', async () => {
		const empty = await sessionProject();
		expect(await readSessionHold(empty, SESSION)).toEqual({ kind: 'none' });
		expect(await heldWorktrees(empty)).toEqual([]);

		const { dir, head, projectDir } = await heldFirstStep();
		expect(await readSessionHold(projectDir, SESSION)).toMatchObject({
			kind: 'open',
			pin: { dir, head, runId: HOLD },
		});
		expect(await readSessionHold(projectDir, 'another')).toEqual({ kind: 'none' });

		const closedBy = { at: '2026-12-17T10:00:00.000Z', reason: 'enough' };
		await writeHeldPinFile(projectDir, { ...(await pinNow(projectDir)), closedBy });
		expect(await readSessionHold(projectDir, SESSION)).toEqual({
			kind: 'ended',
			reason: `held run ${HOLD} was closed by a person: enough`,
		});
	}, 30_000);

	test('belongs to the checkout that made it, though every checkout knows the worktree', async () => {
		const { dir, projectDir } = await heldFirstStep();
		const other = join(dirname(projectDir), 'other');
		await git(projectDir, ['worktree', 'add', '-q', '-b', 'other', other]);
		expect(await sessionPin(other, SESSION)).toBeUndefined();
		expect((await heldWorktrees(other)).map((pin) => pin.dir)).toEqual([dir]);
	}, 30_000);

	test("can't be read as missing when a pin is damaged", async () => {
		const { projectDir } = await heldFirstStep();
		await writeFile(join(projectDir, '.git/aidd/held/broken.json'), '{"runId":"broken"}');
		await expect(readSessionHold(projectDir, SESSION)).rejects.toThrow('not a whole held pin');
		await expect(heldWorktrees(projectDir)).rejects.toThrow('not a whole held pin');
	}, 30_000);

	test('closes by taking its name off the pin, and closing again changes nothing', async () => {
		const { head, projectDir } = await heldFirstStep();
		expect(await closeSessionHold(projectDir, SESSION)).toBe('closed');
		const closed = await pinNow(projectDir);
		expect(closed).toMatchObject({ head, runId: HOLD });
		expect(closed.session).toBeUndefined();
		expect(await closeSessionHold(projectDir, SESSION)).toBe('closed');
		expect(await pinNow(projectDir)).toEqual(closed);
	}, 30_000);

	test('finishes a first publication that died before its pin', async () => {
		const { projectDir, runId } = await cutShort();
		expect(await sessionPin(projectDir, SESSION)).toMatchObject({ runId });
		expect(await readSessionHold(projectDir, SESSION)).toMatchObject({ unpublished: true });
		expect(await closeSessionHold(projectDir, SESSION)).toBe('closed');
		const pin = await readHeldPinFile(projectDir, runId);
		expect(pin).toMatchObject({ runId });
		expect(pin?.session).toBeUndefined();
	}, 30_000);

	test('stays open while a person has to settle that publication', async () => {
		const { projectDir } = await cutShort();
		await writeFile(aidd(projectDir, RECORD), 'changed by someone\n');
		expect(await closeSessionHold(projectDir, SESSION)).toBe('stopped');
		expect(await sessionPin(projectDir, SESSION)).toMatchObject({ session: SESSION });
	}, 30_000);
});

describe('what a failed session says about its branch', () => {
	test('a clean branch can land, and anything past the pin is named', async () => {
		const { dir, head, projectDir } = await heldFirstStep();
		const pin = await pinNow(projectDir);
		expect(await describeHeldBranch(projectDir, { pin })).toContain(
			`aidd land --project-dir ${projectDir} --run ${HOLD} lands it`,
		);
		await writeFile(join(dir, 'half.txt'), 'half\n');
		expect(await describeHeldBranch(projectDir, { pin })).toContain(
			'left uncommitted changes.',
		);
		const tip = await commitFile(dir, 'half.txt', 'half\n');
		const text = await describeHeldBranch(projectDir, { pin });
		expect(text).toContain(`at ${head}`);
		expect(text).toContain(`left commits past it, up to ${tip}.`);
		expect(
			await describeHeldBranch(projectDir, { pin: { ...pin, dir: join(dir, 'gone') } }),
		).toContain('could not be read');
	}, 30_000);
});

// What a first held step leaves when it dies after writing its journal, before its pin.
async function cutShort(): Promise<{ projectDir: string; runId: string }> {
	const { pin, projectDir, publish } = await publishing('first');
	pin.session = SESSION;
	await publish(dieAt('journal'));
	return { projectDir, runId: pin.runId };
}
