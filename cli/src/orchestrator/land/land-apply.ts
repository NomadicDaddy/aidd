// `aidd land --apply`: one checked transaction under the checkout lease (plan r4 section 2, r5).
// Recheck, journal `prepared`, `read-tree -m -u <tip> <head>`, journal `tree-updated`, ref-checked
// `update-ref`, journal `ref-updated`, one landing line, journal `landed`, clean-only cleanup,
// then the journal is removed. A journal found at the start is recovered only from the three
// known states (land-state.ts); anything else is refused with the journal kept.

import type { HeldRunPin } from 'aidd-shared/runs/held-runs';

import { acquireCheckoutLease } from 'aidd-shared/metadata/checkout-leases';
import { activeRunIds } from 'aidd-shared/metadata/records/guards';
import { appendLanding } from 'aidd-shared/runs/held-runs';

import type { LandReport } from './land-check.ts';
import type { Destination } from './land-preconditions.ts';

import { cleanUpLanding } from './land-cleanup.ts';
import { changeGit, statusLines, treeOf } from './land-git.ts';
import {
	advanceJournal,
	journalPath,
	type LandJournal,
	readJournal,
	removeJournal,
	writeJournal,
} from './land-journal.ts';
import { alreadyLanded, landingBlock, readDestination } from './land-preconditions.ts';
import { classifyLandState, describeLandFacts, readLandFacts } from './land-state.ts';

/** Called after each journal phase is recorded; tests throw from it to interrupt a landing. */
export type LandSeam = (phase: 'landed' | 'ref-updated' | 'tree-updated') => void;

export interface LandApplyInput {
	expectHead: string;
	expectRef: Destination;
	pin: HeldRunPin;
	projectDir: string;
	seam?: LandSeam;
}

interface Landing {
	input: LandApplyInput;
	journal: LandJournal;
	path: string;
}

function refuse(...lines: string[]): LandReport {
	return { lines, ok: false };
}

export async function applyLanding(input: LandApplyInput): Promise<LandReport> {
	const { pin, projectDir } = input;
	if (input.expectHead !== pin.head)
		return refuse(`--head ${input.expectHead} is not the held head ${pin.head}`);
	const lease = await acquireCheckoutLease({
		executionDir: projectDir,
		pid: process.pid,
		runId: `land-${pin.runId}`,
	});
	if (!lease.acquired) {
		return refuse(
			`the project checkout is leased (${lease.reason ?? `run ${lease.holder?.runId ?? 'unknown'}`})`,
		);
	}
	try {
		const active = await activeRunIds(projectDir);
		if (active.length > 0)
			return refuse(`an aidd run is active in this project: ${active.join(', ')}`);
		return await applyLeased(input);
	} finally {
		await lease.release();
	}
}

async function applyLeased(input: LandApplyInput): Promise<LandReport> {
	const path = await journalPath(input.projectDir, input.pin.runId);
	if (path === undefined) return refuse('the git directory could not be found');
	if (await alreadyLanded(input.projectDir, input.pin)) return finishLanded(input, path);
	const journal = await readJournal(path);
	if (journal === 'unreadable')
		return refuse(`the landing journal ${path} is unreadable; nothing changed`);
	return journal === 'absent' ? landFresh(input, path) : recover({ input, journal, path });
}

// Already recorded: main is left alone, and only cleanup of what's still provably its own runs.
async function finishLanded(input: LandApplyInput, path: string): Promise<LandReport> {
	const cleanup = await cleanUpLanding(input.projectDir, input.pin);
	await removeJournal(path);
	return {
		lines: [`run ${input.pin.runId} was already landed at ${input.pin.head}`, ...cleanup],
		ok: true,
	};
}

async function freshBlock(input: LandApplyInput): Promise<Destination | string> {
	const status = await statusLines(input.projectDir);
	if (status === undefined) return 'the project checkout status could not be read';
	if (status.length > 0) return `the project checkout is dirty (${status.length} change(s))`;
	const dest = await readDestination(input.projectDir);
	if (typeof dest === 'string') return dest;
	if (dest.ref !== input.expectRef.ref || dest.tip !== input.expectRef.tip) {
		return `the destination is ${dest.ref} at ${dest.tip}, not the checked ${input.expectRef.ref}=${input.expectRef.tip}; run the check again`;
	}
	return (await landingBlock(input.projectDir, input.pin, dest)) ?? dest;
}

async function landFresh(input: LandApplyInput, path: string): Promise<LandReport> {
	const dest = await freshBlock(input);
	if (typeof dest === 'string') return refuse(dest, 'nothing changed');
	const previousTree = await treeOf(input.projectDir, dest.tip);
	const headTree = await treeOf(input.projectDir, input.pin.head);
	if (previousTree === undefined || headTree === undefined)
		return refuse('a landing tree could not be read; nothing changed');
	const { head, runId } = input.pin;
	const journal: LandJournal = {
		head,
		headTree,
		phase: 'prepared',
		previousTip: dest.tip,
		previousTree,
		ref: dest.ref,
		runId,
		startedAt: new Date().toISOString(),
	};
	await writeJournal(path, journal);
	return updateTree({ input, journal, path });
}

/** Two-tree `read-tree -m -u`: moves the index and work tree from one commit's tree to another's. */
function readTree(dir: string, from: string, to: string): ReturnType<typeof changeGit> {
	return changeGit(dir, ['read-tree', '-m', '-u', from, to]);
}

async function updateTree(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const result = await readTree(input.projectDir, journal.previousTip, journal.head);
	if (result.code !== 0)
		return afterFailedStep(landing, `git read-tree failed (${result.stderr})`);
	await advanceJournal(path, journal, 'tree-updated');
	input.seam?.('tree-updated');
	return updateRef(landing);
}

async function updateRef(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const result = await changeGit(input.projectDir, [
		'update-ref',
		'-m',
		`aidd land ${journal.runId}`,
		journal.ref,
		journal.head,
		journal.previousTip,
	]);
	if (result.code !== 0) {
		const back = await readTree(input.projectDir, journal.head, journal.previousTip);
		const tree =
			back.code === 0
				? 'the tree was put back'
				: `putting the tree back failed (${back.stderr})`;
		return afterFailedStep(landing, `git update-ref failed (${result.stderr}); ${tree}`);
	}
	await advanceJournal(path, journal, 'ref-updated');
	input.seam?.('ref-updated');
	return recordLanding(landing);
}

async function recordLanding(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const { head, previousTip, ref, runId } = journal;
	if (!(await alreadyLanded(input.projectDir, input.pin))) {
		await appendLanding(input.projectDir, {
			at: new Date().toISOString(),
			head,
			previousTip,
			ref,
			runId,
		});
	}
	await advanceJournal(path, journal, 'landed');
	input.seam?.('landed');
	const cleanup = await cleanUpLanding(input.projectDir, input.pin);
	await removeJournal(path);
	const landed = `landed ${input.pin.branch} at ${head} on ${ref} (was ${previousTip})`;
	const next = 'next: complete the record with a pinned aidd records change';
	return { lines: [landed, ...cleanup, next], ok: true };
}

// A failed step leaves the journal unless git is provably back where it started.
async function afterFailedStep(landing: Landing, reason: string): Promise<LandReport> {
	const { input, journal, path } = landing;
	const facts = await readLandFacts(input.projectDir, journal);
	if (classifyLandState(journal, facts) === 'nothing-changed') {
		await removeJournal(path);
		return refuse(reason, 'nothing changed');
	}
	return refuse(
		reason,
		`the journal ${path} is kept; the state against it:`,
		...describeLandFacts(journal, facts),
	);
}

function recoveryMismatch(input: LandApplyInput, journal: LandJournal): string | undefined {
	if (journal.runId !== input.pin.runId || journal.head !== input.pin.head) {
		return `the landing journal is for ${journal.runId} at ${journal.head}, not the held ${input.pin.runId} at ${input.pin.head}`;
	}
	const { expectRef } = input;
	if (expectRef.ref === journal.ref && expectRef.tip === journal.previousTip) return undefined;
	return `--expect-ref ${expectRef.ref}=${expectRef.tip} is not the journal's ${journal.ref}=${journal.previousTip}; run the check`;
}

async function recover(landing: Landing): Promise<LandReport> {
	const { input, journal, path } = landing;
	const mismatch = recoveryMismatch(input, journal);
	if (mismatch !== undefined) return refuse(mismatch, 'nothing changed');
	const facts = await readLandFacts(input.projectDir, journal);
	switch (classifyLandState(journal, facts)) {
		case 'after-read-tree':
			return updateRef(landing);
		case 'after-update-ref':
			return recordLanding(landing);
		case 'nothing-changed':
			return landFresh(input, path);
		default:
			return refuse(
				`an interrupted landing left an unknown state; the journal ${path} is kept:`,
				...describeLandFacts(journal, facts),
			);
	}
}
