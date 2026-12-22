// Plan r5: an interrupted landing is recovered by the next --apply only from its three known
// states, and refused, with everything kept, from any other.

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { applyLanding, type LandSeam } from '../../cli/src/orchestrator/land/land-apply.ts';
import { journalPath } from '../../cli/src/orchestrator/land/land-journal.ts';
import { readLandings } from '../../shared/src/runs/held-runs.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { git, type HeldRunFixture, makeHeldRun } from './_helpers/held-run-fixture.ts';

// A held run, an interrupted landing and the retry are a dozen git commands. Unloaded, three runs
// each on 49c51c61, every test here took 2.07 to 2.94 s. The half-changed read-tree test, and then
// the one after the landing line, hit the runner's 15 s default while another run was going
// (real-work-tests-carry-measured-limits, criterion 1;
// remediation-20261218-land-tests-fail-under-load), so each test carries over ten times the
// slowest of them. The first measurement, on e834c66d, gave 2.3 to 3.2 s for the three land test
// files together: this one, land-revise and join-hold.
const recoveryTestTimeoutMs = 60_000;

interface Interrupted extends HeldRunFixture {
	base: string;
	journal: string;
}

function landWith(fixture: Interrupted, seam?: LandSeam) {
	const { base, pin, projectDir } = fixture;
	const expectRef = { ref: 'refs/heads/main', tip: base };
	return applyLanding({
		expectHead: pin.head,
		expectRef,
		projectDir,
		runId: pin.runId,
		...(seam ? { seam } : {}),
	});
}

// A landing that throws right after the journal records `phase`.
async function interruptedAt(phase: Parameters<LandSeam>[0]): Promise<Interrupted> {
	const fixture = await makeHeldRun();
	const base = await git(fixture.projectDir, ['rev-parse', 'HEAD']);
	const journal = (await journalPath(fixture.projectDir, fixture.pin.runId)) ?? '';
	const interrupted = { ...fixture, base, journal };
	const seam: LandSeam = (at) => {
		if (at === phase) throw new Error(`interrupted at ${at}`);
	};
	await expect(landWith(interrupted, seam)).rejects.toThrow(`interrupted at ${phase}`);
	return interrupted;
}

async function state(fixture: Interrupted): Promise<string> {
	const { projectDir } = fixture;
	const index = await git(projectDir, ['ls-files', '--stage']);
	const journal = existsSync(fixture.journal) ? await readFile(fixture.journal, 'utf8') : 'none';
	const tip = await git(projectDir, ['rev-parse', 'refs/heads/main']);
	const head = await git(projectDir, ['symbolic-ref', 'HEAD']);
	const tree = await git(projectDir, ['status', '--porcelain', '--untracked-files=all']);
	return JSON.stringify({ head, index, journal, tip, tree });
}

async function recovered(fixture: Interrupted): Promise<void> {
	const report = await landWith(fixture);
	expect(report.ok).toBe(true);
	expect(await git(fixture.projectDir, ['rev-parse', 'refs/heads/main'])).toBe(fixture.pin.head);
	expect(await readLandings(fixture.projectDir)).toHaveLength(1);
	expect(existsSync(fixture.pin.dir)).toBe(false);
	expect(existsSync(fixture.journal)).toBe(false);
}

async function refusedUnchanged(fixture: Interrupted): Promise<void> {
	const before = await state(fixture);
	const report = await landWith(fixture);
	expect(report.ok).toBe(false);
	expect(report.lines.join('\n')).toContain('checked-out ref');
	expect(await state(fixture)).toBe(before);
	expect(existsSync(fixture.journal)).toBe(true);
	expect(await readLandings(fixture.projectDir)).toEqual([]);
}

async function using(
	phase: Parameters<LandSeam>[0],
	body: (fixture: Interrupted) => Promise<void>,
): Promise<void> {
	const fixture = await interruptedAt(phase);
	try {
		await body(fixture);
	} finally {
		await removeTempTree(fixture.root);
	}
}

describe('aidd land recovery', () => {
	test(
		'after read-tree: update-ref, one landing, cleanup',
		async () => {
			await using('tree-updated', async (fixture) => {
				expect(await git(fixture.projectDir, ['rev-parse', 'refs/heads/main'])).toBe(
					fixture.base,
				);
				await recovered(fixture);
			});
		},
		recoveryTestTimeoutMs,
	);

	test(
		'after update-ref: the landing line once, then cleanup',
		async () => {
			await using('ref-updated', async (fixture) => {
				expect(await readLandings(fixture.projectDir)).toEqual([]);
				await recovered(fixture);
			});
		},
		recoveryTestTimeoutMs,
	);

	test(
		'after the landing line: main untouched, one line, cleanup only once the worktree is clean',
		async () => {
			await using('landed', async (fixture) => {
				const { pin, projectDir } = fixture;
				expect(await readLandings(projectDir)).toHaveLength(1);
				await writeFile(join(pin.dir, 'scratch.txt'), 'dirty\n');
				const kept = await landWith(fixture);
				expect(kept.ok).toBe(true);
				expect(kept.lines.join('\n')).toContain(`kept worktree ${pin.dir}`);
				expect(existsSync(pin.dir)).toBe(true);
				await git(pin.dir, ['clean', '-f', '--', 'scratch.txt']);
				await recovered(fixture);
			});
		},
		recoveryTestTimeoutMs,
	);

	test(
		'partway through read-tree (index at previous, tree half-changed): refused, nothing touched',
		async () => {
			await using('tree-updated', async (fixture) => {
				await git(fixture.projectDir, ['read-tree', fixture.base]);
				await refusedUnchanged(fixture);
			});
		},
		recoveryTestTimeoutMs,
	);

	test(
		'a different ref checked out after the crash: refused',
		async () => {
			await using('tree-updated', async (fixture) => {
				await git(fixture.projectDir, ['symbolic-ref', 'HEAD', 'refs/heads/elsewhere']);
				await git(fixture.projectDir, ['update-ref', 'refs/heads/elsewhere', fixture.base]);
				await refusedUnchanged(fixture);
			});
		},
		recoveryTestTimeoutMs,
	);

	test(
		'the ref moved by someone else after the crash: refused',
		async () => {
			await using('tree-updated', async (fixture) => {
				const { base, projectDir } = fixture;
				const tree = await git(projectDir, ['rev-parse', `${base}^{tree}`]);
				const other = await git(projectDir, [
					'commit-tree',
					tree,
					'-p',
					base,
					'-m',
					'someone else',
				]);
				await git(projectDir, ['update-ref', 'refs/heads/main', other]);
				await refusedUnchanged(fixture);
			});
		},
		recoveryTestTimeoutMs,
	);
});
