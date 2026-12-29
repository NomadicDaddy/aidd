// Fixtures for `aidd records` called from inside a run (records-command-in-aidd-runs): run
// records written as a live consolidation run writes them, and an identity probe whose every part
// (environment, lease holders, ancestry, entry hash) the test sets.
import {
	createCliActiveRunRecord,
	writeCliActiveRunRecord,
} from '../../shared/src/metadata/active-runs.ts';
import { type FeatureLeaseRecord } from '../../shared/src/metadata/feature-lease-claims.ts';
import { planChange } from '../../shared/src/metadata/records/plan-change.ts';
import { planFold } from '../../shared/src/metadata/records/plan-remove.ts';
import { type IdentityProbe } from '../../shared/src/metadata/records/run-identity.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { type RecordPlan } from '../../shared/src/metadata/records/types.ts';
import { type ProcessTableEntry } from '../../shared/src/lib/processTable.ts';
import { NOW } from './records-project.ts';

export const BUNDLE = 'b'.repeat(64);
export const SELF_PID = 900_001;

/** One run as the proof sees it: its record's id, pid and start identity. */
export interface FixtureRun {
	pid: number;
	runId: string;
	startId: string;
}

export const RUN_A: FixtureRun = { pid: 910_001, runId: 'run_consolidate_a', startId: 'proc:111' };
export const RUN_B: FixtureRun = { pid: 910_002, runId: 'run_consolidate_b', startId: 'proc:222' };

/** Write a live run record; by default a consolidate-features directive run with the bundle. */
export async function writeRun(
	project: string,
	run: FixtureRun,
	overrides: { driverId?: string; recordsBundleSha256?: null | string } = {},
): Promise<void> {
	const record = createCliActiveRunRecord({
		backend: 'native',
		id: run.runId,
		mode: 'directive',
		model: undefined,
		pidStartId: run.startId,
		projectDir: project,
		provider: undefined,
		reasoningEffort: 'low',
		recordsBundleSha256:
			overrides.recordsBundleSha256 === undefined ? BUNDLE : overrides.recordsBundleSha256,
		runDriver: {
			driverId: overrides.driverId ?? 'consolidate-features',
			driverKind: 'skill',
			driverSha256: null,
		},
	});
	await writeCliActiveRunRecord({ ...record, pid: run.pid, state: 'run_agent' });
}

export const leaseOf = (run: FixtureRun): FeatureLeaseRecord => ({
	acquiredAt: NOW.toISOString(),
	featureId: 'checkout',
	pid: run.pid,
	runId: run.runId,
	startId: run.startId,
});

const entry = (pid: number, ppid: number, startId: string): ProcessTableEntry => ({
	pid,
	ppid,
	startId,
});

/** A probe for a caller descended from `parent`, naming `named` in its environment. */
export function probeFor(
	named: string,
	parent: FixtureRun,
	options: {
		entrySha256?: null | string;
		envName?: string;
		holders?: FeatureLeaseRecord[];
	} = {},
): IdentityProbe {
	return {
		ancestry: () =>
			Promise.resolve([
				entry(SELF_PID, 900_000, 'proc:1'),
				entry(900_000, parent.pid, 'proc:2'),
				entry(parent.pid, 1, parent.startId),
			]),
		entrySha256: () =>
			Promise.resolve(options.entrySha256 === undefined ? BUNDLE : options.entrySha256),
		env: { [options.envName ?? 'AIDD_AGENT_RUN_ID']: named },
		holders: () => Promise.resolve(options.holders ?? [leaseOf(parent)]),
		selfPid: SELF_PID,
	};
}

/** The fold the consolidation run makes: the fixture finding into notes-grid. */
export async function foldPlan(project: string): Promise<RecordPlan> {
	return planFold(
		await readProjectSnapshot(project),
		{
			finding: 'remediation-20261201-say-what-failed',
			spec: '1. Verify the grid lists every note.\n2. Verify a note opens in the editor.\n3. Verify a failed save names the note.',
			target: 'notes-grid',
		},
		NOW,
	);
}

/** A notes trim of notes-grid: its notes replaced by one shorter line, nothing else. */
export async function trimPlan(
	project: string,
	extra: Record<string, unknown> = {},
): Promise<RecordPlan> {
	return planChange(
		await readProjectSnapshot(project),
		{ feature: 'notes-grid', set: { notes: ['Trimmed.'], ...extra } },
		NOW,
	);
}
