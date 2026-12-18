// Roger's R23 findings on slice A (#102238): the ref moves only while the journal's branch is
// checked out, a landing line is readable before cleanup, cleanup removes only what git still
// registers as this held run's, and a held run stays landable without its run ledger line.

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';

import { runLandCommand } from '../../cli/src/commands/land.ts';
import { applyLanding, type LandSeam } from '../../cli/src/orchestrator/land/land-apply.ts';
import { journalPath } from '../../cli/src/orchestrator/land/land-journal.ts';
import { findHeldPin } from '../../cli/src/orchestrator/land/land-preconditions.ts';
import { holdLockReason } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { readHeldPinFile, writeHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import { readLandings } from '../../shared/src/runs/held-runs.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { git, type HeldRunFixture, makeHeldRun } from './_helpers/held-run-fixture.ts';

type Landable = { base: string } & HeldRunFixture;

// A held run and its landing are a dozen git commands. Alone and unloaded, the pin-file test took
// 3.15 s on e834c66d; it hit the runner's 15 s default while another aidd run was going
// (remediation-20261217-short-limit-tests-fail-under-load), so it carries over ten times that.
const landTestTimeoutMs = 60_000;

const roots: string[] = [];
afterAll(async () => {
	for (const root of roots) await removeTempTree(root);
});

async function heldRun(runId: string): Promise<Landable> {
	const fixture = await makeHeldRun(runId);
	roots.push(fixture.root);
	return { ...fixture, base: await git(fixture.projectDir, ['rev-parse', 'HEAD']) };
}

function land(fixture: Landable, seam?: LandSeam) {
	const { base, pin, projectDir } = fixture;
	return applyLanding({
		expectHead: pin.head,
		expectRef: { ref: 'refs/heads/main', tip: base },
		projectDir,
		runId: pin.runId,
		...(seam ? { seam } : {}),
	});
}

describe('aidd land after R23 (#102238)', () => {
	test('a checkout switched between read-tree and update-ref moves no ref and records nothing', async () => {
		const fixture = await heldRun('switch');
		const seam: LandSeam = (phase) => {
			if (phase !== 'tree-updated') return;
			Bun.spawnSync(['git', '-C', fixture.projectDir, 'switch', '-c', 'other'], {
				windowsHide: true,
			});
		};
		const report = await land(fixture, seam);
		expect(report.ok).toBe(false);
		expect(report.lines.join('\n')).toContain('no longer in the state read-tree left');
		expect(await git(fixture.projectDir, ['rev-parse', 'refs/heads/main'])).toBe(fixture.base);
		expect(await git(fixture.projectDir, ['rev-parse', 'refs/heads/other'])).toBe(fixture.base);
		const journal = (await journalPath(fixture.projectDir, fixture.pin.runId)) ?? '';
		expect(existsSync(journal)).toBe(true);
		expect(await readLandings(fixture.projectDir)).toEqual([]);
		expect(existsSync(fixture.pin.dir)).toBe(true);
	});

	test('a torn landings tail is finished first, so the new landing stays readable', async () => {
		const fixture = await heldRun('torn');
		const ledger = join(fixture.projectDir, '.aidd', 'landings.jsonl');
		await writeFile(ledger, '{"torn":');
		const report = await land(fixture);
		expect(report.ok).toBe(true);
		const landings = await readLandings(fixture.projectDir);
		expect(landings.map(({ head, runId }) => ({ head, runId }))).toEqual([
			{ head: fixture.pin.head, runId: 'torn' },
		]);
		expect((await readFile(ledger, 'utf8')).split('\n')[0]).toBe('{"torn":');
	});

	test('cleanup keeps a moved worktree and its branch, which is checked out there', async () => {
		const fixture = await heldRun('moved');
		const { pin, projectDir } = fixture;
		const moved = join(fixture.root, 'moved-elsewhere');
		await git(projectDir, ['worktree', 'unlock', pin.dir]);
		await git(projectDir, ['worktree', 'move', pin.dir, moved]);
		await git(projectDir, [
			'worktree',
			'lock',
			'--reason',
			holdLockReason('moved', pin.branch),
			moved,
		]);
		const report = await land(fixture);
		expect(report.ok).toBe(true);
		expect(await git(projectDir, ['rev-parse', 'refs/heads/main'])).toBe(pin.head);
		expect(existsSync(moved)).toBe(true);
		expect(await git(projectDir, ['rev-parse', `refs/heads/${pin.branch}`])).toBe(pin.head);
		expect(report.lines.join('\n')).toContain(
			`kept branch ${pin.branch}: it is checked out in`,
		);
	});

	test('cleanup keeps a worktree at the pinned path that is not locked as this held run', async () => {
		const fixture = await heldRun('relocked');
		const { pin, projectDir } = fixture;
		await git(projectDir, ['worktree', 'unlock', pin.dir]);
		await git(projectDir, ['worktree', 'lock', '--reason', 'someone else', pin.dir]);
		const report = await land(fixture);
		expect(report.ok).toBe(true);
		expect(existsSync(pin.dir)).toBe(true);
		expect(report.lines.join('\n')).toContain('it is not locked as this held run');
		expect(await git(projectDir, ['rev-parse', `refs/heads/${pin.branch}`])).toBe(pin.head);
	});

	test(
		'a held run whose ledger line was never written lands from its pin file, which then goes',
		async () => {
			const fixture = await heldRun('unledgered');
			const { pin, projectDir } = fixture;
			await writeFile(join(projectDir, '.aidd', 'runs.jsonl'), '');
			expect(await findHeldPin(projectDir, pin.runId)).toBeUndefined();
			await writeHeldPinFile(projectDir, pin);
			expect(await findHeldPin(projectDir, pin.runId)).toEqual(pin);
			expect(await runLandCommand(['--project-dir', projectDir, '--run', pin.runId])).toBe(0);
			const report = await land(fixture);
			expect(report.ok).toBe(true);
			expect(await readHeldPinFile(projectDir, pin.runId)).toBeUndefined();
		},
		landTestTimeoutMs,
	);
});

// Roger #102262, Morticia #102265, Steward #102266 (option A): the write names the journal's ref,
// so a same-tip switch after the final probe can move only the reviewed ref, never `other`, and the
// landing is then incomplete: nothing recorded, rolled back or cleaned up, the journal kept.
function checkoutState(dir: string): string {
	const out = (args: string[]) =>
		Bun.spawnSync(['git', '-C', dir, ...args], { windowsHide: true }).stdout.toString();
	return out(['ls-files', '--stage']) + out(['status', '--porcelain', '--untracked-files=all']);
}

describe('a same-tip switch after the final probe (option A)', () => {
	test.each([
		['attached', ['switch', '-c', 'other']],
		['detached', ['switch', '--detach']],
	])('%s: only the reviewed ref moves, and the landing is not recorded', async (name, args) => {
		const fixture = await heldRun(`late-${name}`);
		const { base, pin, projectDir } = fixture;
		await writeHeldPinFile(projectDir, pin);
		let afterSwitch = '';
		const seam: LandSeam = (phase) => {
			if (phase !== 'ref-ready') return;
			Bun.spawnSync(['git', '-C', projectDir, ...args], { windowsHide: true });
			afterSwitch = checkoutState(projectDir);
		};
		const report = await land(fixture, seam);
		expect(report.ok).toBe(false);
		const text = report.lines.join('\n');
		expect(text).toContain(`refs/heads/main went from ${base} to ${pin.head}`);
		expect(text).toContain('nothing is recorded, rolled back or cleaned up');
		expect(await git(projectDir, ['rev-parse', 'refs/heads/main'])).toBe(pin.head);
		if (name === 'attached') {
			expect(await git(projectDir, ['rev-parse', 'refs/heads/other'])).toBe(base);
			expect(text).toContain('checked-out ref: refs/heads/other');
		} else {
			expect(await git(projectDir, ['rev-parse', 'HEAD'])).toBe(base);
			expect(text).toContain('checked-out ref: none (detached');
		}
		expect(checkoutState(projectDir)).toBe(afterSwitch);
		expect(await readLandings(projectDir)).toEqual([]);
		expect(existsSync((await journalPath(projectDir, pin.runId)) ?? '')).toBe(true);
		expect(await readHeldPinFile(projectDir, pin.runId)).toEqual(pin);
		const list = await git(projectDir, ['worktree', 'list', '--porcelain']);
		expect(list).toContain(`locked ${holdLockReason(pin.runId, pin.branch)}`);
	});
});
