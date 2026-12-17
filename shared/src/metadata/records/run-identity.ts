// Which run, if any, is calling `aidd records` from inside itself (records-command-in-aidd-runs).
// A consolidate-features run folds and trims through the command, which otherwise refuses while
// any run is active, its caller's own included. The exemption needs proof, never a claim: the run
// id a run gives its agent (AIDD_AGENT_RUN_ID) only picks which active-run record to test, and
// AIDD_EXT_RUN_ID is not read at all. The proof holds only when that record, the run's
// checkout-lease claim and the caller's own process ancestry all name the same run id, pid and
// process start identity. The agent can write the canonical `.aidd` in directive mode, so this
// is a guard against a stray or forged caller, not a security boundary.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { type ProcessTableEntry, readProcessAncestry } from '../../lib/processTable.ts';
import { AGENT_RUN_ID_ENV } from '../../subprocess-env.ts';
import { activeRunFilePath } from '../active-runs/locate.ts';
import {
	type CliActiveRunRecord,
	isCliRunTerminal,
	parseCliActiveRunRecord,
} from '../active-runs/record.ts';
import { checkoutLeaseHolders } from '../checkout-leases.ts';
import { type FeatureLeaseRecord } from '../feature-lease-claims.ts';

/** The only skill whose run the exemption covers. */
export const CONSOLIDATION_SKILL_ID = 'consolidate-features';

/** How far up the process tree the caller looks for its run: shells and runtimes sit between. */
const ANCESTRY_HOPS = 64;

/** A run proven to be the caller's own. */
export interface CallingRun {
	pid: number;
	/** The bundle staged for the run, which alone may claim the exemption. */
	recordsBundleSha256: null | string;
	runId: string;
	startId: string;
}

/** What the proof reads; tests replace each part. */
export interface IdentityProbe {
	ancestry: (pid: number, maxHops: number) => Promise<ProcessTableEntry[]>;
	/** The sha256 of the script this process was started with, or null when it can't be read. */
	entrySha256: () => Promise<null | string>;
	env: Record<string, string | undefined>;
	holders: (projectDir: string) => Promise<FeatureLeaseRecord[]>;
	selfPid: number;
}

/** The probe of this process, as it really runs. */
export function liveProbe(): IdentityProbe {
	return {
		ancestry: readProcessAncestry,
		entrySha256: async () => {
			try {
				return createHash('sha256')
					.update(await readFile(Bun.main))
					.digest('hex');
			} catch {
				return null;
			}
		},
		// Only the one variable the proof reads; AIDD_EXT_RUN_ID is deliberately left out.
		env: { [AGENT_RUN_ID_ENV]: process.env[AGENT_RUN_ID_ENV] },
		holders: checkoutLeaseHolders,
		selfPid: process.pid,
	};
}

async function readRunRecord(
	projectDir: string,
	runId: string,
): Promise<CliActiveRunRecord | undefined> {
	try {
		return parseCliActiveRunRecord(
			JSON.parse(await readFile(activeRunFilePath(projectDir, runId), 'utf8')),
		);
	} catch {
		return undefined;
	}
}

/** A live consolidate-features directive run. */
function isLiveConsolidation(record: CliActiveRunRecord): boolean {
	return (
		!isCliRunTerminal(record) &&
		record.mode === 'directive' &&
		record.driverKind === 'skill' &&
		record.driverId === CONSOLIDATION_SKILL_ID
	);
}

/** A live consolidate-features directive run whose process and start identity are recorded. */
function consolidationRun(record: CliActiveRunRecord | undefined): CallingRun | null {
	if (record === undefined || !isLiveConsolidation(record)) return null;
	if (record.pid === null || record.pidStartId === null || record.pidStartId === '') return null;
	const { id: runId, pid, pidStartId: startId, recordsBundleSha256 } = record;
	return { pid, recordsBundleSha256, runId, startId };
}

/** The run holds the checkout lease under its own id, pid and start identity. */
async function holdsLease(
	projectDir: string,
	run: CallingRun,
	probe: IdentityProbe,
): Promise<boolean> {
	const holders = await probe.holders(projectDir).catch(() => []);
	return holders.some(
		(claim) =>
			claim.runId === run.runId && claim.pid === run.pid && claim.startId === run.startId,
	);
}

/** The run's process, with its start identity, is an ancestor of the caller. */
async function isAncestor(run: CallingRun, probe: IdentityProbe): Promise<boolean> {
	const chain = await probe.ancestry(probe.selfPid, ANCESTRY_HOPS).catch(() => []);
	return chain.some((entry) => entry.pid === run.pid && entry.startId === run.startId);
}

/**
 * The run calling from inside itself, when every part of the proof agrees; otherwise null, and the
 * command's ordinary refusals stand.
 * @param projectDir - The project the command writes.
 * @param probe - What the proof reads.
 * @returns The proven calling run, or null.
 */
export async function provenCallingRun(
	projectDir: string,
	probe: IdentityProbe,
): Promise<CallingRun | null> {
	const run = await namedRun(projectDir, probe);
	if (run === null) return null;
	// The caller runs this aidd's own build of the command. The same source builds the same
	// bytes, so this does not tell runs apart; the lease and ancestry below name the run.
	if ((await probe.entrySha256()) !== run.recordsBundleSha256) return null;
	if (!(await holdsLease(projectDir, run, probe))) return null;
	return (await isAncestor(run, probe)) ? run : null;
}

/** The consolidation run the caller's AIDD_AGENT_RUN_ID names, if it staged a bundle. */
async function namedRun(projectDir: string, probe: IdentityProbe): Promise<CallingRun | null> {
	const runId = probe.env[AGENT_RUN_ID_ENV];
	if (runId === undefined || runId === '') return null;
	const run = consolidationRun(await readRunRecord(projectDir, runId));
	if (run === null || run.runId !== runId || run.recordsBundleSha256 === null) return null;
	return run;
}
