import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';

import { eq } from 'drizzle-orm';

import { runs } from '../../backend/src/db/schema.ts';
import {
	findCliActiveRun,
	listCliActiveRuns,
	listCliActiveRunsForProject,
} from '../../backend/src/services/run/cliActiveRuns.ts';
import { killRun, stopRun } from '../../backend/src/services/run/control.ts';
import { ingestCompletedCliRuns } from '../../backend/src/services/run/ingest.ts';
import { isProcessPossiblyAlive } from '../../shared/src/lib/processLiveness.ts';
import { readProcessEntry } from '../../shared/src/lib/processTable.ts';
import { readCliActiveRunRecords } from '../../shared/src/metadata/active-runs.ts';
import { runStopFilePath } from '../../shared/src/metadata/paths.ts';
import { controlFixture } from './_helpers/control-fixture.ts';
import { refuseSignals, spawnSleeper, writeRunRecord } from './_helpers/run-process-fixture.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';

allowProcessStops();

// A run started as administrator answers every signal from an ordinary panel with EPERM. Stop and
// Kill read that as "no such process": they marked the run ended and deleted its stop request, and
// it went on editing the repository with nothing able to stop it.

const RUNS = { cli: 'refused_cli', panel: 'refused_panel' } as const;
const FRESH = 0;
const STALE = 10 * 60_000;
type StartIdentity = 'matching' | 'none' | 'other';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** One running run, known to the panel's database or only by its CLI record. */
async function runningRun(
	kind: 'cli' | 'panel',
	options: { ageMs: number; identity?: StartIdentity; refuse?: boolean },
) {
	const sleeper = spawnSleeper();
	cleanups.push(() => sleeper.kill());
	const { pid } = sleeper;
	const startId = (await readProcessEntry(pid))?.startId;
	expect(startId).toBeDefined();
	const identities = { matching: startId ?? null, none: null, other: `${startId}9` };

	// Without a database row of its own, a run is a command-line one, found by its record.
	const id = RUNS[kind];
	const fixture = await controlFixture(RUNS.panel, Date.now() - STALE);
	cleanups.push(fixture.cleanup);
	const broadcasts: unknown[] = [];
	const ctx = {
		...fixture.ctx,
		config: { web: { allowedRoots: [fixture.projectPath], ignoredFolders: [] } },
		hub: { broadcast: (event: unknown) => broadcasts.push(event) },
	} as unknown as typeof fixture.ctx;
	await writeRunRecord(fixture.projectPath, {
		ageMs: options.ageMs,
		id,
		pid,
		pidStartId: identities[options.identity ?? 'matching'],
	});
	const refused = options.refuse === false ? undefined : refuseSignals(pid);
	if (refused) cleanups.push(refused.restore);

	const panelRow = async () =>
		(await fixture.ctx.db.select().from(runs).where(eq(runs.id, id)))[0];
	const cliRecord = async () =>
		(
			await readCliActiveRunRecords(fixture.projectPath, {
				includeCompleted: true,
				staleMs: Infinity,
			})
		)[0];
	return {
		broadcasts,
		ctx,
		kill: () => killRun(ctx, id),
		note: async () => (await panelRow())?.errorMessage,
		projectPath: fixture.projectPath,
		processRuns: () => isProcessPossiblyAlive(pid),
		sleeper,
		state: async () =>
			kind === 'panel' ? (await panelRow())?.status : (await cliRecord())?.state,
		stop: () => stopRun(ctx, id),
		stopRequested: () => existsSync(runStopFilePath(fixture.projectPath, id)),
	};
}

describe.each(['panel', 'cli'] as const)('a %s run', (kind) => {
	const ended = kind === 'panel' ? 'killed' : 'stopped';

	test.each([
		['a fresh heartbeat', FRESH, 'matching'],
		['a stale heartbeat and a matching start time', STALE, 'matching'],
		['a stale heartbeat and no start time to compare', STALE, 'none'],
	] as const)(
		'Stop, refused a signal, keeps the run and its request: %s',
		async (_, ageMs, identity) => {
			const run = await runningRun(kind, { ageMs, identity });
			await run.stop();
			expect(await run.state()).toBe('running');
			expect(run.stopRequested()).toBe(true);
			if (kind === 'panel' && identity === 'none')
				expect(await run.note()).toContain('could not be confirmed as this run');
		},
	);

	test.each([
		['fresh', FRESH],
		['stale', STALE],
	])('Kill that is refused answers 409 and keeps the run: %s heartbeat', async (_, ageMs) => {
		const run = await runningRun(kind, { ageMs });
		await expect(run.kill()).rejects.toMatchObject({
			message: expect.stringContaining('administrator window'),
			status: 409,
		});
		expect(await run.state()).toBe('running');
		expect(run.stopRequested()).toBe(true);
		expect(run.broadcasts).toEqual([
			{
				payload: expect.objectContaining({ status: 'running', stopRequested: true }),
				runId: RUNS[kind],
				type: 'run_status',
			},
		]);
	});

	test('Kill never signals a pid another process holds, even behind a fresh heartbeat', async () => {
		const run = await runningRun(kind, { ageMs: FRESH, identity: 'other', refuse: false });
		await expect(run.kill()).rejects.toMatchObject({ status: 409 });
		expect(run.processRuns()).toBe(true);
		expect(await run.state()).toBe('running');
		expect(run.stopRequested()).toBe(true);
	});

	test('Kill on a stale run it cannot confirm signals nothing, retires it, leaves the request', async () => {
		const run = await runningRun(kind, { ageMs: STALE, identity: 'none', refuse: false });
		await run.kill();
		expect(run.processRuns()).toBe(true);
		expect(await run.state()).toBe(ended);
		expect(run.stopRequested()).toBe(true);
	});

	test('Kill on a stale run whose pid was reused retires it without a request', async () => {
		const run = await runningRun(kind, { ageMs: STALE, identity: 'other', refuse: false });
		await run.kill();
		expect(run.processRuns()).toBe(true);
		expect(await run.state()).toBe(ended);
		expect(run.stopRequested()).toBe(false);
	});

	test('a process that is slow to go is killed, not refused', async () => {
		const run = await runningRun(kind, { ageMs: FRESH });
		setTimeout(() => run.sleeper.kill(), 1_000);
		await run.kill();
		expect(await run.state()).toBe(ended);
		expect(run.stopRequested()).toBe(false);
	});

	test('Kill on an ordinary run ends its process', async () => {
		const run = await runningRun(kind, { ageMs: FRESH, refuse: false });
		await run.kill();
		expect(run.processRuns()).toBe(false);
		expect(await run.state()).toBe(ended);
	});
});

// The page reloads its list from the records, which read any stale heartbeat as a failed run.
test('a stale CLI run that is still working stays listed, after Kill and on every reload', async () => {
	const run = await runningRun('cli', { ageMs: STALE });
	await expect(run.kill()).rejects.toMatchObject({ status: 409 });
	const working = expect.objectContaining({ canKill: true, canStop: true, status: 'running' });
	for (let reload = 0; reload < 2; reload++) {
		expect(await listCliActiveRuns(run.ctx, true)).toEqual([working]);
		expect(await listCliActiveRunsForProject(run.projectPath)).toEqual([working]);
	}
	expect((await findCliActiveRun(run.ctx, RUNS.cli))?.state).toBe('running');
	// Nor is it filed as finished, which would delete the record it is found by.
	const ingest = run.ctx as unknown as Parameters<typeof ingestCompletedCliRuns>[0];
	expect(await ingestCompletedCliRuns(ingest)).toBe(0);
	expect(await run.state()).toBe('running');
});

test('a stale CLI run whose pid was reused is still listed as failed', async () => {
	const run = await runningRun('cli', { ageMs: STALE, identity: 'other', refuse: false });
	expect(await listCliActiveRuns(run.ctx, true)).toEqual([
		expect.objectContaining({ canKill: false, canStop: false, status: 'failed' }),
	]);
});
