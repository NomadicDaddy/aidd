// A pipeline session that holds its work, over a real git project. The run service is a fake, and each
// run's worktree, commits and pin come from the code a CLI run uses, so the session sees real holds.

import { eq } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { PipelineSessionRow } from '../../../backend/src/services/pipeline/types.ts';
import type { RecipeStepDefinition } from '../../../backend/src/types.ts';
import type { HeldRunPin } from '../../../shared/src/runs/held-pin.ts';

import { pipelineSessions, runs as runsTable } from '../../../backend/src/db/schema.ts';
import { canonicalProjectPath } from '../../../backend/src/paths.ts';
import { readHeldPinFile } from '../../../shared/src/runs/held-pin-file.ts';
import { commitFile, initProject } from '../../cli/_helpers/held-run-fixture.ts';
import {
	record,
	recordPath,
	startStep,
	writeLog,
} from '../../cli/_helpers/held-session-fixture.ts';
import { put } from '../../cli/_helpers/publishing-fixture.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { type FakeRunRow, makeStopHarness, waitFor } from './pipeline-stop-harness.ts';

export type HeldPipeline = Awaited<ReturnType<typeof makeStopHarness>>;

// What the panel records for a held run: a parked exit 77 ingests as waiting_approval
// (terminalStatusFromHeartbeat), never as failed.
const HELD: Partial<FakeRunRow> = {
	exitCode: 77,
	status: 'waiting_approval',
	stopReason: 'held_for_review',
	worktreeMergeStatus: 'held',
};
export const FAILED: Partial<FakeRunRow> = {
	errorMessage: 'it broke',
	exitCode: 1,
	status: 'failed',
};

/** A harness over a committed git project with records `one` and `two` in progress. */
export async function withHeldPipeline(
	run: (harness: HeldPipeline) => Promise<void>,
): Promise<void> {
	const workspace = await testTempDir('aidd-held-pipeline-');
	const harness = await makeStopHarness(workspace);
	try {
		await initProject(workspace);
		for (const id of ['one', 'two'])
			await put(harness.projectDir, recordPath(id), record(id, 'in_progress'));
		await run(harness);
	} finally {
		harness.dispose();
	}
}

/** An `aidd-cli` coding step. */
export function coding(
	id: string,
	extra: Partial<RecipeStepDefinition> = {},
): RecipeStepDefinition {
	return { configJson: { prompt: id }, id, name: id, stepType: 'aidd-cli', ...extra };
}

export async function launched(h: HeldPipeline, count: number): Promise<void> {
	await waitFor(() => h.runs.options.length === count, `launch ${count}`);
}

/** End a run in the fake service and in its row, as the CLI and the web app leave a finished run. */
export async function endRun(
	h: HeldPipeline,
	id: string,
	sessionId: string,
	outcome: Partial<FakeRunRow>,
): Promise<void> {
	// What an outcome leaves out stays as the test set it.
	const { status = 'failed', stopReason, summary } = outcome;
	const { worktreeMergeStatus = null } = outcome;
	await h.db
		.update(runsTable)
		.set({ pipelineSessionId: sessionId, status, stopReason, summary, worktreeMergeStatus })
		.where(eq(runsTable.id, id));
	h.runs.finish(id, outcome);
}

/** How a recipe's prompt step ends when it stops for a person: a directive run fails. */
export const ASKING: Partial<FakeRunRow> = {
	exitCode: 1,
	status: 'failed',
	stopReason: 'blocked_needs_user_input',
	summary: 'directive run incomplete: it needs a decision',
};

/** Do the nth run's work for real: a commit, a completed record, and a held or joined ending. The
 * session sees the run end only after `beforeEnd`. */
export async function holdWork(
	h: HeldPipeline,
	nth: number,
	work: { file: string; record: string },
	beforeEnd: () => Promise<void> = async () => undefined,
	asks = false,
): Promise<string> {
	const id = `run_${nth}`;
	const hold = h.runs.options[nth - 1]?.hold;
	if (hold?.sessionId === undefined) throw new Error(`${id} was not launched to hold`);
	const step = await startStep(h.projectDir, id, {
		holdSession: hold.sessionId,
		...(hold.pin === undefined ? {} : { holdRunId: hold.pin.runId }),
	});
	const { dir } = step.worktree;
	const head = await commitFile(dir, work.file, `${work.file}\n`);
	await put(dir, recordPath(work.record), record(work.record, 'completed'));
	await writeLog(dir, `00${nth}.log`, `${id}\n`);
	const result = await step.finish(asks ? 1 : 0, { asks });
	if (result.mergeStatus !== 'held') throw new Error(`${id} not held: ${result.withheldReason}`);
	await beforeEnd();
	const ending = asks ? { ...ASKING, worktreeMergeStatus: 'held' } : HELD;
	await endRun(h, id, hold.sessionId, ending);
	return head;
}

export async function ended(h: HeldPipeline, sessionId: string, status: string): Promise<void> {
	const live = new Set(['queued', 'running', 'stopping']);
	let now: string | undefined;
	await waitFor(async () => {
		const row = await h.session(sessionId);
		now = row?.status;
		return row !== undefined && !live.has(row.status) && row.hold !== 'closing';
	}, `session ${sessionId} to end`);
	if (now !== status) throw new Error(`session ended ${now}, not ${status}`);
}

export async function pinOf(h: HeldPipeline, runId = 'run_1'): Promise<HeldRunPin> {
	const pin = await readHeldPinFile(h.projectDir, runId);
	if (pin === undefined) throw new Error(`no pin for ${runId}`);
	return pin;
}

export async function metrics(
	h: HeldPipeline,
	sessionId: string,
): Promise<Record<string, unknown>> {
	const path = join(h.projectDir, '.aidd/runtime/pipeline-sessions', sessionId, 'metrics.json');
	return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

/** The command a session prints for the hold `run_1` made, with the path as its row spells it. */
export function landLine(h: HeldPipeline): string {
	return `aidd land --project-dir ${canonicalProjectPath(h.projectDir)} --run run_1`;
}

export function landFixture(h: HeldPipeline, pin: HeldRunPin) {
	return { pin, projectDir: h.projectDir, root: dirname(h.projectDir) };
}

/** A session's row as it stands. */
export async function rowOf(h: HeldPipeline, id: string): Promise<PipelineSessionRow> {
	const [row] = await h.db.select().from(pipelineSessions).where(eq(pipelineSessions.id, id));
	if (row === undefined) throw new Error(`no session ${id}`);
	return row;
}

/** An ended session whose one step holds a commit and completed record `one`. */
export async function heldSession(h: HeldPipeline): Promise<PipelineSessionRow> {
	const session = await h.launch({ id: 'x', name: 'X', steps: [coding('first')] }, true);
	await launched(h, 1);
	await holdWork(h, 1, { file: 'first.txt', record: 'one' });
	await ended(h, session.id, 'completed');
	return rowOf(h, session.id);
}
