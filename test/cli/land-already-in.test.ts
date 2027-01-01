// A hold whose commits are already in the branch it was meant for, because a later run built on them:
// `aidd land` closes it there and moves nothing, and keeps it whenever that could lose something.

import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import type { HeldRunPin } from '../../shared/src/runs/held-pin.ts';

import { runLandCommand } from '../../cli/src/commands/land.ts';
import { applyLanding } from '../../cli/src/orchestrator/land/land-apply.ts';
import { checkLanding } from '../../cli/src/orchestrator/land/land-check.ts';
import { readHeldPinFile, writeHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import { appendLanding, readLandings } from '../../shared/src/runs/held-runs.ts';
import { commitOf } from '../../shared/src/runs/land-git.ts';
import { journalPath, writeJournal } from '../../shared/src/runs/land-journal.ts';
import { removeTempTree } from '../backend/_helpers/remove-temp-tree.ts';
import { commitFile, git, makeHeldRun } from './_helpers/held-run-fixture.ts';

const MAIN = 'refs/heads/main';
// Each test makes a repository with a worktree and runs dozens of git commands.
const landTestTimeoutMs = 60_000;

interface Hold {
	pin: HeldRunPin;
	projectDir: string;
}

const tipOf = (dir: string, ref = MAIN): Promise<string> => git(dir, ['rev-parse', ref]);

/** A hold whose head main has, with one commit on top, unless `into` names another branch. */
async function withHold(
	body: (hold: Hold) => Promise<void>,
	{ into = 'main', target = MAIN as null | string } = {},
): Promise<void> {
	const { pin: made, projectDir, root } = await makeHeldRun();
	try {
		const pin = { ...made, ...(target === null ? {} : { target }) };
		await writeHeldPinFile(projectDir, pin);
		if (into !== 'main') await git(projectDir, ['switch', '-c', into]);
		await git(projectDir, ['merge', '--ff-only', pin.head]);
		await commitFile(projectDir, 'next.txt', 'the next run\n');
		await body({ pin, projectDir });
	} finally {
		await removeTempTree(root);
	}
}

interface Flags {
	alreadyIn?: string;
	head?: string;
	ref?: string;
	tip?: string;
}

async function apply({ pin, projectDir }: Hold, flags: Flags = {}) {
	const { alreadyIn, head = pin.head, ref = MAIN } = flags;
	const expectRef = { ref, tip: flags.tip ?? (await tipOf(projectDir, ref)) };
	return applyLanding({ alreadyIn, expectHead: head, expectRef, projectDir, runId: pin.runId });
}

/** Everything closing could change: the refs, the worktrees with their locks, the pin, the landings. */
async function standOf({ pin, projectDir }: Hold): Promise<unknown> {
	return {
		landings: await readLandings(projectDir),
		pin: await readHeldPinFile(projectDir, pin.runId),
		refs: await git(projectDir, ['for-each-ref']),
		status: await git(projectDir, ['status', '--porcelain']),
		worktrees: await git(projectDir, ['worktree', 'list', '--porcelain']),
	};
}

/** The check and the apply both refuse with these words, and neither changes anything. */
async function expectKept(hold: Hold, words: string[], flags: Flags = {}): Promise<void> {
	const before = await standOf(hold);
	const check = await checkLanding(hold.projectDir, hold.pin, flags.alreadyIn);
	const report = await apply(hold, flags);
	for (const { lines, ok } of [check, report]) {
		expect(ok).toBe(false);
		for (const word of words) expect(lines.join('\n')).toContain(word);
	}
	expect(await standOf(hold)).toEqual(before);
}

describe('a hold that is already in its branch', () => {
	test(
		'is closed there, and only its own things go',
		() =>
			withHold(async (hold) => {
				const { pin, projectDir } = hold;
				const tip = await tipOf(projectDir);
				const before = await standOf(hold);
				const check = await checkLanding(projectDir, pin);
				expect(check.ok).toBe(true);
				expect(check.lines.slice(1)).toEqual([
					`nothing is left to land: ${MAIN} at ${tip} already contains the held head`,
					`close the hold with: --apply --head ${pin.head} --expect-ref ${MAIN}=${tip}`,
				]);
				expect(await standOf(hold)).toEqual(before);

				const report = await apply(hold);
				expect(report.ok).toBe(true);
				expect(report.lines[0]).toContain(`was already in ${MAIN} at ${tip}`);
				expect(await tipOf(projectDir)).toBe(tip);
				expect(await readLandings(projectDir)).toEqual([
					expect.objectContaining({
						alreadyIn: true,
						head: pin.head,
						pin,
						previousTip: tip,
						ref: MAIN,
						runId: pin.runId,
					}),
				]);
				expect(existsSync(pin.dir)).toBe(false);
				expect(await readHeldPinFile(projectDir, pin.runId)).toBeUndefined();
				expect(await git(projectDir, ['branch', '--list', pin.branch])).toBe('');
				expect(await git(projectDir, ['worktree', 'list'])).not.toContain(pin.branch);
				expect((await apply(hold)).lines[0]).toContain('already landed');
				expect(await readLandings(projectDir)).toHaveLength(1);
			}),
		landTestTimeoutMs,
	);

	test(
		'closes whatever is checked out or uncommitted in the project, which it never touches',
		() =>
			withHold(async (hold) => {
				const { pin, projectDir } = hold;
				await git(projectDir, ['switch', '-c', 'other', pin.head]);
				await writeFile(join(projectDir, 'file.txt'), 'somebody works here\n');
				expect((await apply(hold, { ref: 'refs/heads/other' })).ok).toBe(false);
				expect((await apply(hold)).ok).toBe(true);
				expect(await git(projectDir, ['status', '--porcelain'])).toContain('file.txt');
				expect(await git(projectDir, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/other');
			}),
		landTestTimeoutMs,
	);

	test(
		'stays when its branch or its head moved after the check',
		() =>
			withHold(async (hold) => {
				const { projectDir } = hold;
				const checked = await tipOf(projectDir);
				await commitFile(projectDir, 'later.txt', 'later\n');
				const before = await standOf(hold);
				const moved = await apply(hold, { tip: checked });
				expect(moved).toMatchObject({ ok: false, refusal: 'project-moved' });
				expect(moved.lines.join('\n')).toContain('run the check again');
				const other = await apply(hold, { head: '0'.repeat(40) });
				expect(other).toMatchObject({ ok: false, refusal: 'work-moved' });
				expect(await standOf(hold)).toEqual(before);
			}),
		landTestTimeoutMs,
	);

	test(
		'stays when only another branch has it, the checked-out one too',
		() =>
			withHold(
				async (hold) => {
					const words = ['refs/heads/release already contains', `was meant for ${MAIN}`];
					await expectKept(hold, words, { ref: 'refs/heads/release' });
					const named = { alreadyIn: 'refs/heads/release', ref: 'refs/heads/release' };
					await expectKept(hold, [`meant for ${MAIN}, not refs/heads/release`], named);
				},
				{ into: 'release' },
			),
		landTestTimeoutMs,
	);

	test(
		'stays with uncommitted source, which it names, and with a commit only its branch has',
		() =>
			withHold(async (hold) => {
				const { pin, projectDir } = hold;
				await writeFile(join(pin.dir, 'scratch.txt'), 'not saved\n');
				await expectKept(hold, ['uncommitted changes: scratch.txt']);
				await commitFile(pin.dir, 'scratch.txt', 'only here\n');
				await expectKept(hold, ['the branch moved after the review', 'add scratch.txt']);
				expect(await tipOf(projectDir, pin.branch)).not.toBe(pin.head);
			}),
		landTestTimeoutMs,
	);

	test(
		'stays while a session may still add to it',
		() =>
			withHold(async ({ pin, projectDir }) => {
				const open = { ...pin, session: 's1' };
				await writeHeldPinFile(projectDir, open);
				await expectKept({ pin: open, projectDir }, ['--close-session s1']);
			}),
		landTestTimeoutMs,
	);

	test(
		'finishes an interrupted landing first',
		() =>
			withHold(async (hold) => {
				const { pin, projectDir } = hold;
				const path = (await journalPath(projectDir, pin.runId)) ?? '';
				await writeJournal(path, {
					head: pin.head,
					headTree: pin.head,
					phase: 'prepared',
					previousTip: pin.base,
					previousTree: pin.base,
					ref: MAIN,
					runId: pin.runId,
					startedAt: '2027-01-01T00:00:00.000Z',
				});
				const flags = { alreadyIn: MAIN, tip: pin.base };
				expect((await apply(hold, flags)).lines[0]).toContain('has to finish before');
				expect(existsSync(path)).toBe(true);
			}),
		landTestTimeoutMs,
	);

	test(
		"stays when the run started on another run's branch, which is no home for it",
		() =>
			withHold(
				async (hold) => {
					await expectKept(hold, ['already contains the held head'], {
						ref: 'refs/heads/aidd/run-first',
					});
				},
				{ into: 'aidd/run-first', target: 'refs/heads/aidd/run-first' },
			),
		landTestTimeoutMs,
	);
});

describe('a hold that records no target', () => {
	test(
		'is closed only in the branch a person names',
		() =>
			withHold(
				async (hold) => {
					const { pin, projectDir } = hold;
					await expectKept(hold, ['does not record', '--already-in refs/heads/<branch>']);
					await git(projectDir, ['branch', 'old', pin.base]);
					const old = { alreadyIn: 'refs/heads/old', ref: 'refs/heads/old' };
					await expectKept(hold, ['does not contain the held head'], old);
					const check = await checkLanding(projectDir, pin, MAIN);
					expect(check.lines.at(-1)).toContain(`--already-in ${MAIN}`);
					expect((await apply(hold, { alreadyIn: MAIN })).ok).toBe(true);
				},
				{ target: null },
			),
		landTestTimeoutMs,
	);

	test(
		"is never closed in a run's own branch, or in one that is not named exactly",
		() =>
			withHold(
				async (hold) => {
					const { pin, projectDir } = hold;
					const own = `refs/heads/${pin.branch}`;
					await git(projectDir, ['branch', 'aidd/run-other', pin.head]);
					await git(projectDir, ['symbolic-ref', 'refs/heads/alias', own]);
					const named: [string, string][] = [
						[own, "is a run's own branch"],
						['refs/heads/aidd/run-other', "is a run's own branch"],
						[
							own.toUpperCase().replace('REFS/HEADS', 'refs/heads'),
							"a run's own branch",
						],
						[`${own}^0`, "is a run's own branch"],
						['refs/heads/alias', 'is not the exact name'],
						['refs/heads/main^0', 'is not the exact name'],
						['refs/heads/MAIN', 'is not the exact name'],
						['refs/heads/aidd', 'is not the exact name'],
					];
					for (const [ref, words] of named)
						await expectKept(hold, [words], { alreadyIn: ref, ref, tip: pin.head });
				},
				{ target: null },
			),
		landTestTimeoutMs,
	);
});

describe('a closing that was interrupted after it was recorded', () => {
	test(
		'is finished only while the branch still has the work',
		() =>
			withHold(async (hold) => {
				const { pin, projectDir } = hold;
				const tip = await tipOf(projectDir);
				const at = '2027-01-01T00:00:00.000Z';
				const { head, runId } = pin;
				const event = {
					alreadyIn: true,
					at,
					head,
					pin,
					previousTip: tip,
					ref: MAIN,
					runId,
				} as const;
				await appendLanding(projectDir, event);
				await git(projectDir, ['reset', '--hard', pin.base]);
				const before = await standOf(hold);
				const refused = await apply(hold);
				expect(refused.ok).toBe(false);
				expect(refused.lines.join('\n')).toContain('does not contain the landed');
				expect(await standOf(hold)).toEqual(before);
				await git(projectDir, ['checkout', '--detach']);
				await git(projectDir, ['symbolic-ref', MAIN, `refs/heads/${pin.branch}`]);
				expect((await apply(hold)).ok).toBe(false);
				expect(existsSync(pin.dir)).toBe(true);
				expect(await commitOf(projectDir, `refs/heads/${pin.branch}`)).toBe(pin.head);
				await git(projectDir, ['symbolic-ref', '--delete', MAIN]);
				await git(projectDir, ['checkout', '-b', 'main', tip]);
				expect((await apply(hold)).ok).toBe(true);
				expect(existsSync(pin.dir)).toBe(false);
			}),
		landTestTimeoutMs,
	);
});

describe('aidd land on the command line', () => {
	test(
		'refuses to close while a run is active, and closes with the flags it printed',
		() =>
			withHold(async (hold) => {
				const { pin, projectDir } = hold;
				const target = ['--project-dir', projectDir, '--run', pin.runId];
				const tip = await tipOf(projectDir);
				const flags = ['--apply', '--head', pin.head, '--expect-ref', `${MAIN}=${tip}`];
				const activeRuns = join(projectDir, '.aidd', 'active-runs');
				await mkdir(activeRuns, { recursive: true });
				await writeFile(join(activeRuns, 'run_other.json'), '{}');
				const before = await standOf(hold);
				expect((await apply(hold)).lines.join('\n')).toContain('run_other');
				expect(await runLandCommand([...target, ...flags])).toBe(1);
				expect(await standOf(hold)).toEqual(before);
				await rm(join(activeRuns, 'run_other.json'));
				expect(await runLandCommand(target)).toBe(0);
				expect(await runLandCommand([...target, ...flags])).toBe(0);
				expect(existsSync(pin.dir)).toBe(false);
			}),
		landTestTimeoutMs,
	);
});
