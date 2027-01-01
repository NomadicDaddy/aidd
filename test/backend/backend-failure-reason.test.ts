import { afterEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { dirname } from 'node:path';

import { runs } from '../../backend/src/db/schema.ts';
import { reconcileStaleRuns } from '../../backend/src/services/run/activeRunReconcile.ts';
import {
	findCliActiveRun,
	killCliRun,
	listCliActiveRuns,
	requestCliRunStop,
} from '../../backend/src/services/run/cliActiveRuns.ts';
import { terminalize } from '../../backend/src/services/run/heartbeatTransitions.ts';
import { ingestCompletedCliRuns } from '../../backend/src/services/run/ingest.ts';
import { UNCONFIRMED_PID_NOTE_PREFIX } from '../../backend/src/services/run/types.ts';
import {
	type CliActiveRunRecord,
	createCliActiveRunRecord,
	readCliActiveRunRecords,
	writeCliActiveRunRecord,
} from '../../shared/src/metadata/active-runs.ts';
import { controlFixture } from './_helpers/control-fixture.ts';

// The backend's reason has to reach the run's row and the open page on every way a run can end.

const RUN = 'run_backend_failure';
const PAYMENT = 'API error (status 402 Payment Required)';
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A run's row, its last record on disk as the CLI leaves it, and what the page is told. */
async function failedRun(reported: null | string, rowMessage: null | string = null) {
	const fixture = await controlFixture(RUN, Date.now() - 5_000);
	cleanups.push(fixture.cleanup);
	await fixture.ctx.db.update(runs).set({ errorMessage: rowMessage }).where(eq(runs.id, RUN));
	const sent: unknown[] = [];
	const ctx = {
		...fixture.ctx,
		config: { web: { allowedRoots: [dirname(fixture.projectPath)], ignoredFolders: [] } },
		hub: {
			broadcast: ({ payload }: { payload: { error?: string } }) => sent.push(payload.error),
		},
	};
	await writeCliActiveRunRecord({
		...createCliActiveRunRecord({
			backend: 'grok',
			id: RUN,
			mode: 'coding',
			model: undefined,
			projectDir: fixture.projectPath,
			provider: undefined,
			reasoningEffort: 'low',
		}),
		completedAt: Date.now(),
		errorMessage: reported,
		exitCode: 1,
		state: 'failed',
		stopReason: 'exit_error',
	});
	const [record] = await readCliActiveRunRecords(fixture.projectPath, { includeCompleted: true });
	return {
		ctx: ctx as never,
		record: record as CliActiveRunRecord,
		removeRow: () => fixture.ctx.db.delete(runs).where(eq(runs.id, RUN)),
		row: async () => (await fixture.ctx.db.select().from(runs).where(eq(runs.id, RUN)))[0],
		sent,
	};
}

type FailedRun = Awaited<ReturnType<typeof failedRun>>;

const ENDINGS: [name: string, end: (run: FailedRun) => Promise<unknown>, isTold: boolean][] = [
	['while the panel runs', ({ ctx, record }) => terminalize(ctx, record), true],
	['at the panel start', ({ ctx }) => reconcileStaleRuns(ctx), true],
	['when finished runs are taken in', ({ ctx }) => ingestCompletedCliRuns(ctx), false],
];

const LONG = `${PAYMENT} ${'x '.repeat(1_000)}`;
const REASONS: [name: string, reported: null | string, shown: null | string][] = [
	['as the backend gave it', PAYMENT, PAYMENT],
	['cut to 1,000 characters', LONG, LONG.slice(0, 1_000)],
	['without its key', `${PAYMENT} token=leftright`, `${PAYMENT} token=[REDACTED]`],
	['as none when there is none', null, null],
];

describe.each(ENDINGS)('the reason of a run that ended %s', (_name, end, isTold) => {
	test.each(REASONS)('is kept %s', async (_case, reported, shown) => {
		const run = await failedRun(reported);
		await end(run);
		expect(await run.row()).toMatchObject({ errorMessage: shown, status: 'failed' });
		expect(run.sent).toEqual(isTold ? [shown ?? undefined] : []);
	});

	test('does not replace what the web set', async () => {
		const run = await failedRun(PAYMENT, 'Stopped by the web.');
		await end(run);
		expect((await run.row())?.errorMessage).toBe('Stopped by the web.');
		expect(run.sent).toEqual(isTold ? ['Stopped by the web.'] : []);
	});

	test('replaces the note of a stop that could not be confirmed', async () => {
		const run = await failedRun(PAYMENT, `${UNCONFIRMED_PID_NOTE_PREFIX} 1`);
		await end(run);
		expect((await run.row())?.errorMessage).toBe(PAYMENT);
	});
});

test('a run without a row gets one with the reason, and the page is told', async () => {
	const run = await failedRun(PAYMENT);
	await run.removeRow();
	await terminalize(run.ctx, run.record);
	expect((await run.row())?.errorMessage).toBe(PAYMENT);
	expect(run.sent).toEqual([PAYMENT]);
});

describe('a finished run that has no row', () => {
	test.each(REASONS)('shows its reason %s', async (_case, reported, shown) => {
		const run = await failedRun(reported);
		const [listed] = await listCliActiveRuns(run.ctx, true);
		expect(listed?.errorMessage).toBe(shown);
		expect((await findCliActiveRun(run.ctx, RUN))?.errorMessage).toBe(shown);
	});

	test.each([
		['Stop', requestCliRunStop],
		['Kill', killCliRun],
	])('tells the page its reason again on %s', async (_name, press) => {
		const run = await failedRun(PAYMENT);
		await press(run.ctx, run.record);
		expect(run.sent).toEqual([PAYMENT]);
	});
});
