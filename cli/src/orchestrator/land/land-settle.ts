// A hold whose publication was cut short: what the check says about it, and `aidd land --settle`,
// which finishes it when someone else has since changed one of its files. Settling keeps each such
// file as it is now and writes the rest. It is bound to the publication by the reviewed head, and to
// each file by the hash the check printed, so nobody keeps a state they haven't seen.

import type { LandReport } from 'aidd-shared/runs/land-report';

import {
	finishPublication,
	pendingPublication,
	type PublicationJournal,
	type StoppedFile,
	stoppedFiles,
	type UnfinishedPublication,
	writePublication,
} from 'aidd-shared/runs/held-publication';

import { refuse, refuseAs, withLandLease } from './land-lease.ts';
import { applyFlags, readDestination } from './land-preconditions.ts';

export interface SettleInput {
	expectHead: string;
	/** The files to keep as they are: `.aidd` path to the hash the check printed. */
	keep: ReadonlyMap<string, string>;
	projectDir: string;
	runId: string;
}

/** What stopped a publication, and the command that settles it. */
export function describeStopped({ head, stopped }: UnfinishedPublication): string[] {
	const keeps = stopped.map(({ now, path }) => ` --keep "${path}=${now}"`).join('');
	const changed = stopped.map(({ path }) => `  changed since by someone else: ${path}`);
	return [...changed, `finish it with: --settle --head ${head}${keeps}`];
}

/** An apply's refusal when the publication it has to finish first stopped. The command it prints
 * takes the head being published, which a person who typed an older one hasn't reviewed. */
export function refuseUnfinished(
	runId: string,
	expectHead: string,
	unfinished: UnfinishedPublication,
): LandReport {
	const { head } = unfinished;
	return refuseAs(
		'unfinished-publication',
		`publishing held run ${runId} was cut short and can't be finished; nothing landed`,
		...(head === expectHead
			? []
			: [`--head ${expectHead} is not the head being published, ${head}; review that one`]),
		...describeStopped(unfinished),
	);
}

// A publication nobody's edit stopped is finished by an apply, or alone by a settle.
async function waysToFinish(projectDir: string, journal: PublicationJournal): Promise<string[]> {
	const { head } = journal.pin;
	const stopped = await stoppedFiles(projectDir, journal);
	const settle = describeStopped({ head, stopped });
	if (stopped.length > 0) return settle;
	const dest = await readDestination(projectDir);
	if (typeof dest === 'string') return settle;
	return [
		`finish it and land it with: ${applyFlags(head, dest.ref, dest.tip)}`,
		...settle.map((line) => `or only ${line}`),
	];
}

/** The check's report when the run's publication was cut short, or undefined when it wasn't. */
export async function checkPending(
	projectDir: string,
	runId: string,
): Promise<LandReport | undefined> {
	const journal = await pendingPublication(projectDir, runId);
	if (journal === undefined) return undefined;
	return refuseAs(
		'unfinished-publication',
		`held run ${runId}: publishing ${journal.pin.branch} at ${journal.pin.head} was cut short; its records and pin may not agree yet`,
		...(await waysToFinish(projectDir, journal)),
	);
}

// Every stopped file must be kept at exactly the state it is in now, and nothing else may be.
function keepGap(
	keep: ReadonlyMap<string, string>,
	stopped: readonly StoppedFile[],
): string | undefined {
	const now = new Map(stopped.map((file) => [file.path, file.now]));
	const extra = [...keep.keys()].find((path) => !now.has(path));
	if (extra !== undefined) return `${extra} did not stop the publication, so it can't be kept`;
	const unkept = stopped.find((file) => keep.get(file.path) !== file.now);
	if (unkept === undefined) return undefined;
	return keep.has(unkept.path)
		? `${unkept.path} is now ${unkept.now}, not the checked ${keep.get(unkept.path)}`
		: `${unkept.path} was changed by someone else and no --keep names it`;
}

// A kept file's journal entry becomes the state it is in, so rolling forward leaves it alone and
// still stops if it changes again.
function settledJournal(
	journal: PublicationJournal,
	keep: ReadonlyMap<string, string>,
): PublicationJournal {
	const at = new Date().toISOString();
	const kept = [...keep].map(([path, sha256]) => ({ at, path, sha256 }));
	const settled = [...(journal.pin.settled ?? []), ...kept];
	return {
		...journal,
		files: journal.files.map((file) => {
			const now = keep.get(file.path);
			return now === undefined ? file : { after: now, before: now, path: file.path };
		}),
		pin: settled.length === 0 ? journal.pin : { ...journal.pin, settled },
	};
}

async function settleLeased(input: SettleInput): Promise<LandReport> {
	const { expectHead, keep, projectDir, runId } = input;
	const journal = await pendingPublication(projectDir, runId);
	if (journal === undefined)
		return refuse(`held run ${runId} has no publication to finish; nothing changed`);
	const { head } = journal.pin;
	if (expectHead !== head)
		return refuse(`--head ${expectHead} is not the head being published, ${head}`);
	const stopped = await stoppedFiles(projectDir, journal);
	const gap = keepGap(keep, stopped);
	if (gap !== undefined)
		return refuse(gap, 'nothing changed', ...describeStopped({ head, stopped }));
	const settled = settledJournal(journal, keep);
	if (keep.size > 0) await writePublication(projectDir, settled);
	const result = await finishPublication(projectDir, settled);
	if (result.stopped.length > 0) {
		return refuse(
			`the publication stopped again after ${result.written} file(s)`,
			...describeStopped({ head, stopped: result.stopped }),
		);
	}
	return {
		lines: [
			`finished publishing held run ${runId} at ${head}; wrote ${result.written} file(s)`,
			...[...keep.keys()].map(
				(path) => `kept ${path} as it was; correct it with aidd records change`,
			),
			'next: run the check again',
		],
		ok: true,
	};
}

export async function settleHold(input: SettleInput): Promise<LandReport> {
	return withLandLease(input.projectDir, input.runId, () => settleLeased(input));
}
