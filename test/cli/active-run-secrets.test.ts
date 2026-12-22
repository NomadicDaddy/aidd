import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { type CliActiveRunRecord, readCliActiveRunRecords } from 'aidd-shared/metadata/active-runs';
import { CliActiveRunHeartbeat } from '../../cli/src/orchestrator/active-run-heartbeat.ts';
import type {
	RunFinalSummary,
	RunIterationArtifact,
} from '../../cli/src/orchestrator/orchestrator.ts';
import { initialRunTotals } from '../../cli/src/orchestrator/run/types.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempRoot } from '../_helpers/temp.ts';

// remediation-20261222-early-ended-run-summary-skips-secret-scrub: the fallback ledger line and the
// live record kept a credential the model had quoted. Every credential here is made up.
const FAKE = `ghp_${'FAKEfake0123456789'.repeat(2)}`;
const QUOTED = `Set the token to ${FAKE} and retried.`;
const CLEANED = 'Set the token to [REDACTED] and retried.';

const tmpRoot = join(testTempRoot, 'active-run-secrets-tests');
const config: ResolvedConfig = {
	cli: 'native',
	defaultProvider: 'zhipu',
	dirtyTreeThreshold: 50,
	idleNudgeTimeoutSeconds: 1,
	idleTimeoutSeconds: 1,
	maxConsecutiveTimeoutRetries: 2,
	maxIterations: 1,
	model: 'glm-5.3',
	noClean: false,
	noWorkBackoffMs: 0,
	quitOnAbort: 0,
	rateLimitBackoffSeconds: 300,
	rateLimitBufferSeconds: 60,
	reasoningEffort: 'low',
	timeoutSeconds: 3600,
	preflightDoctor: false,
	web: defaultWebConfig,
};

async function startRun(name: string, commandArgs: null | string[] = null) {
	const projectDir = join(tmpRoot, name);
	await mkdir(join(projectDir, '.aidd', 'features'), { recursive: true });
	const plan = resolveRunPlan(
		parseArgs(['--project-dir', projectDir, '--cli', 'native']),
		config,
	);
	const heartbeat = await CliActiveRunHeartbeat.start(plan, { commandArgs });
	if (!heartbeat) throw new Error('Heartbeat was not created');
	const liveRecord = async (): Promise<CliActiveRunRecord> => {
		const [record] = await readCliActiveRunRecords(projectDir, { includeCompleted: true });
		if (!record) throw new Error('No live record');
		return record;
	};
	const ledgerLine = async () =>
		JSON.parse(await readFile(join(projectDir, '.aidd', 'runs.jsonl'), 'utf8')) as Record<
			string,
			unknown
		>;
	return { heartbeat, ledgerLine, liveRecord, stopFile: plan.stopPolicy.stopFile };
}

const iteration = (summary: string): RunIterationArtifact =>
	({ structured: { summary } }) as unknown as RunIterationArtifact;

afterEach(async () => {
	await removeTempTree(tmpRoot);
});

describe('a run summary that quotes a credential', () => {
	test.each([
		['stopped', 'stop_requested'],
		['failed', 'process_exit'],
	])('is scrubbed when the run ends early: %s', async (state, stopReason) => {
		const run = await startRun(`early-${state}`);
		await run.heartbeat.observer.onIteration?.(iteration(QUOTED));
		if (state === 'stopped') await writeFile(run.stopFile, 'stop\n');
		await run.heartbeat.dispose();

		expect(await run.ledgerLine()).toMatchObject({
			fallbackSummary: true,
			stopReason,
			summary: CLEANED,
		});
		expect(await run.liveRecord()).toMatchObject({ state, summary: CLEANED });
	});

	test('is scrubbed in the live record while the run goes on', async () => {
		const run = await startRun('during');
		await run.heartbeat.observer.onIteration?.(iteration(QUOTED));
		expect((await run.liveRecord()).summary).toBe(CLEANED);
		await run.heartbeat.dispose();
	});

	test('is scrubbed in both summaries when the run ends normally', async () => {
		const run = await startRun('normal-end');
		const summary: RunFinalSummary = {
			aiSummary: QUOTED,
			backendExitCode: 0,
			commitsCreated: [],
			completedFeatures: [],
			diffStat: null,
			exitCode: 0,
			fileChangePathsTruncated: false,
			filesCreated: [],
			filesEdited: [],
			runId: run.heartbeat.id,
			runLedgerDirty: false,
			scopeOverrun: false,
			selectedFeatures: [],
			stopReason: 'completed',
			summary: QUOTED,
			totals: { ...initialRunTotals },
		};
		await run.heartbeat.observer.onFinalSummary?.(summary);
		await run.heartbeat.dispose();
		expect(await run.liveRecord()).toMatchObject({ aiSummary: CLEANED, summary: CLEANED });
	});
});

test('a summary without a credential, and the replay arguments, are written as given', async () => {
	const plain = 'Fixed the token parser: 3 files, "quoted" text and a \\ backslash.';
	// Looks like an assignment to the scrubber, but the panel replays the run from these.
	const commandArgs = ['aidd', '--directive', 'Rename token: value to key'];
	const run = await startRun('unchanged', commandArgs);
	await run.heartbeat.observer.onIteration?.(iteration(plain));
	await run.heartbeat.dispose();
	expect(await run.liveRecord()).toMatchObject({ commandArgs, summary: plain });
	expect((await run.ledgerLine()).summary).toBe(plain);
});
