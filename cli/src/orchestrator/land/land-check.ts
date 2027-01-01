// `aidd land` without --apply: read-only. It never writes the journal, the ledgers, a ref, the
// index or the working tree, and never cleans up. With a journal present it reports which state the
// interrupted landing left and whether --apply will recover it or refuse.

import type { HeldRunPin } from 'aidd-shared/runs/held-pin';
import type { LandReport } from 'aidd-shared/runs/land-report';

import { journalPath, type LandJournal, readJournal } from 'aidd-shared/runs/land-journal';

import { checkAlreadyIn, findHome } from './land-already-in.ts';
import { refuseAs } from './land-lease.ts';
import {
	applyFlags,
	landingBlock,
	landingCommits,
	landingOf,
	readDestination,
} from './land-preconditions.ts';
import { classifyLandState, describeLandFacts, readLandFacts } from './land-state.ts';

function pinLine(pin: HeldRunPin): string {
	return `held run ${pin.runId}: ${pin.branch} at ${pin.head} (worktree ${pin.dir})`;
}

async function checkJournal(projectDir: string, journal: LandJournal): Promise<LandReport> {
	const facts = await readLandFacts(projectDir, journal);
	const state = classifyLandState(journal, facts);
	const started = `an interrupted landing (journal phase ${journal.phase}, started ${journal.startedAt})`;
	if (state === 'unknown') {
		return {
			lines: [
				`${started} left an unknown state; --apply will refuse:`,
				...describeLandFacts(journal, facts),
			],
			ok: false,
		};
	}
	return {
		lines: [
			`${started}: state ${state}; --apply will recover this.`,
			`apply with: ${applyFlags(journal.head, journal.ref, journal.previousTip)}`,
		],
		ok: true,
	};
}

/** The check's report for a held pin. `alreadyIn` is the branch a person says has its work. */
export async function checkLanding(
	projectDir: string,
	pin: HeldRunPin,
	alreadyIn?: string,
): Promise<LandReport> {
	const head = [pinLine(pin)];
	if ((await landingOf(projectDir, pin.runId)) !== undefined) {
		return {
			lines: [...head, 'already landed; --apply only finishes any cleanup left.'],
			ok: true,
		};
	}
	const path = await journalPath(projectDir, pin.runId);
	if (path === undefined)
		return { lines: [...head, 'the git directory could not be found'], ok: false };
	const journal = await readJournal(path);
	if (journal === 'unreadable')
		return {
			lines: [...head, `the landing journal ${path} is unreadable; --apply will refuse`],
			ok: false,
		};
	if (journal !== 'absent') {
		const report = await checkJournal(projectDir, journal);
		return { ...report, lines: [...head, ...report.lines] };
	}
	const home = await findHome(projectDir, pin, alreadyIn);
	if (home === undefined) return checkFresh(projectDir, pin, head);
	const report = await checkAlreadyIn(projectDir, pin, home);
	return { ...report, lines: [...head, ...report.lines] };
}

async function checkFresh(
	projectDir: string,
	pin: HeldRunPin,
	head: string[],
): Promise<LandReport> {
	const dest = await readDestination(projectDir);
	if (typeof dest === 'string') return refuseAs('detached', ...head, dest);
	const block = await landingBlock(projectDir, pin, dest);
	if (block !== undefined)
		return refuseAs(
			block.refusal,
			...head,
			`destination ${dest.ref} at ${dest.tip}`,
			block.line,
		);
	const commits = await landingCommits(projectDir, dest.tip, pin.head);
	return {
		lines: [
			...head,
			`destination ${dest.ref} at ${dest.tip}`,
			`${commits.length} commit(s) would land:`,
			...commits.map((line) => `  ${line}`),
			`apply with: ${applyFlags(pin.head, dest.ref, dest.tip)}`,
		],
		ok: true,
	};
}
