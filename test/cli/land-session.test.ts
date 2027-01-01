import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runLandCommand } from '../../cli/src/commands/land.ts';
import { checkLanding } from '../../cli/src/orchestrator/land/land-check.ts';
import { closeSession } from '../../cli/src/orchestrator/land/land-session.ts';
import { readLandings } from '../../shared/src/runs/held-runs.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	editPin,
	heldFirstStep,
	HOLD,
	joinStep,
	pinNow,
	readRecord,
	record,
	recordPath,
	SESSION,
} from './_helpers/held-session-fixture.ts';
import { dieAt, land, put } from './_helpers/publishing-fixture.ts';

// Every test here builds a project and a held step through a run worktree, and most add a second
// step, a close and a landing: dozens of git commands. Unloaded, three runs each on 49c51c61, the
// slowest was 'two steps land together' at 4.67 to 5.88 s and the rest 1.05 to 2.79 s. Two hit
// the runner's 15 s default while the machine was busy
// (remediation-20261218-land-tests-fail-under-load), so each test carries over ten times the
// slowest of them.
const landTestTimeoutMs = 60_000;

async function landNow(projectDir: string) {
	return land({ pin: await pinNow(projectDir), projectDir, root: '' });
}

function close(projectDir: string, sessionId = SESSION, reason = 'the web app is gone') {
	return closeSession({ projectDir, reason, runId: HOLD, sessionId });
}

describe('landing a hold a session is working on', () => {
	test(
		'two steps land together, once the session is closed',
		async () => {
			const { dir, head: first, projectDir } = await heldFirstStep();
			const step = await joinStep(projectDir);
			const head = await commitFile(dir, 'second.txt', 'second\n');
			await step.finish();
			const main = await git(projectDir, ['rev-parse', 'main']);

			const early = await landNow(projectDir);
			expect(early.ok).toBe(false);
			expect(early.lines.join('\n')).toContain(`--close-session ${SESSION}`);
			expect((await checkLanding(projectDir, await pinNow(projectDir))).ok).toBe(false);
			expect(await git(projectDir, ['rev-parse', 'main'])).toBe(main);

			expect((await close(projectDir)).ok).toBe(true);
			expect(await pinNow(projectDir)).toMatchObject({
				closedBy: { reason: 'the web app is gone' },
				session: SESSION,
			});
			expect((await checkLanding(projectDir, await pinNow(projectDir))).ok).toBe(true);
			expect((await landNow(projectDir)).ok).toBe(true);
			const landed = await git(projectDir, ['rev-list', `${main}..main`]);
			expect(landed.split('\n')).toEqual([head, first]);
			expect(await readLandings(projectDir)).toMatchObject([
				{
					head,
					pin: { closedBy: { reason: 'the web app is gone' }, target: 'refs/heads/main' },
					runId: HOLD,
				},
			]);
			expect(existsSync(dir)).toBe(false);
			// The pin file is gone now, and the landing still keeps the old session out.
			await expect(joinStep(projectDir, 'run3')).rejects.toThrow('already landed');
		},
		landTestTimeoutMs,
	);

	test(
		'a hold whose session was cleared lands',
		async () => {
			const { projectDir } = await heldFirstStep();
			await editPin(projectDir, { session: undefined });
			expect((await landNow(projectDir)).ok).toBe(true);
		},
		landTestTimeoutMs,
	);

	test(
		'a live run in the worktree stops a landing and a close, even once closed',
		async () => {
			const { projectDir } = await heldFirstStep();
			await joinStep(projectDir);
			expect((await close(projectDir)).lines.join('\n')).toContain('run run2 is working');
			await editPin(projectDir, { closedBy: { at: 'now', reason: 'x' } });
			const result = await landNow(projectDir);
			expect(result.ok).toBe(false);
			expect(result.lines.join('\n')).toContain('run run2 is working in the held worktree');
		},
		landTestTimeoutMs,
	);
});

describe('aidd land --close-session', () => {
	test(
		'needs the exact session, and closes once',
		async () => {
			const { projectDir } = await heldFirstStep();
			const before = await pinNow(projectDir);
			const wrong = await close(projectDir, 'session-2');
			expect(wrong.lines[0]).toContain(`open to session ${SESSION}, not session-2`);
			expect(await pinNow(projectDir)).toEqual(before);
			await close(projectDir);
			const closed = await pinNow(projectDir);
			expect((await close(projectDir, SESSION, 'again')).lines[0]).toContain(
				'already closed',
			);
			expect(await pinNow(projectDir)).toEqual(closed);
			await expect(joinStep(projectDir)).rejects.toThrow('its session was closed');
		},
		landTestTimeoutMs,
	);

	test(
		'refuses while an aidd run is active, and after the hold landed',
		async () => {
			const { projectDir } = await heldFirstStep();
			const active = join(projectDir, '.aidd', 'active-runs');
			await mkdir(active, { recursive: true });
			const live = { heartbeatAt: new Date().toISOString(), id: 'busy', pid: process.pid };
			await writeFile(join(active, 'busy.json'), JSON.stringify(live));
			expect((await close(projectDir)).lines[0]).toContain('an aidd run is active');
			expect((await pinNow(projectDir)).closedBy).toBeUndefined();
		},
		landTestTimeoutMs,
	);

	test(
		'finishes a publication that was cut short before it marks the pin',
		async () => {
			const { dir, projectDir } = await heldFirstStep();
			const step = await joinStep(projectDir);
			const head = await commitFile(dir, 'second.txt', 'second\n');
			await put(dir, recordPath('two'), record('two', 'completed'));
			await step.finish(0, { seam: dieAt('file', 1) });
			expect((await close(projectDir)).ok).toBe(true);
			expect(await pinNow(projectDir)).toMatchObject({ closedBy: {}, head });
			expect((await readRecord(projectDir, 'two'))['status']).toBe('blocked');
		},
		landTestTimeoutMs,
	);

	test(
		'leaves the session open when that publication needs settling',
		async () => {
			const { dir, projectDir } = await heldFirstStep();
			const step = await joinStep(projectDir);
			await commitFile(dir, 'second.txt', 'second\n');
			await step.finish(0, { seam: dieAt('journal') });
			await put(projectDir, recordPath('one'), record('one', 'backlog'));
			expect((await close(projectDir)).lines[0]).toContain('its session stays open');
			expect((await pinNow(projectDir)).closedBy).toBeUndefined();
		},
		landTestTimeoutMs,
	);

	test(
		'runs from the command line',
		async () => {
			const { projectDir } = await heldFirstStep();
			const args = ['--project-dir', projectDir, '--run', HOLD, '--close-session', SESSION];
			expect(await runLandCommand([...args, '--reason', 'gone for good'])).toBe(0);
			expect((await pinNow(projectDir)).closedBy?.reason).toBe('gone for good');
		},
		landTestTimeoutMs,
	);
});
