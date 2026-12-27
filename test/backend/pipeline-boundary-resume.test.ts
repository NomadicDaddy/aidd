import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import type { WebDatabase } from '../../backend/src/db/client.ts';
import type { RecipeDefinition } from '../../backend/src/types.ts';
import type { WebSocketHub } from '../../backend/src/webSocketHub.ts';

import { pipelineSessions, pipelineStepResults } from '../../backend/src/db/schema.ts';
import { BroadcastService } from '../../backend/src/services/pipeline/broadcastService.ts';
import { ReportBuilder } from '../../backend/src/services/pipeline/reportBuilder.ts';
import { PipelineSessionExecutor } from '../../backend/src/services/pipeline/sessionExecutor.ts';
import {
	boundaryHarness,
	gitProject,
	insertRun,
	managed,
	metadataContext,
	seedSession,
	SESSION_ID,
} from './_helpers/boundary-pipeline.ts';
import { testTempDirSync } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// A real folder: finishing a session writes its metrics into the project.
const PROJECT = testTempDirSync('aidd-boundary-resume-');

function recipe(id: string, steps: RecipeDefinition['steps']): RecipeDefinition {
	return { id, name: id, parameters: [], steps } as unknown as RecipeDefinition;
}

const TOP = recipe('recipe', [managed('one', { onFailure: 'continue' }), managed('two')]);

type Row = typeof pipelineStepResults.$inferInsert;

async function seedRow(db: WebDatabase, row: Partial<Row> & Pick<Row, 'id' | 'sequenceNumber'>) {
	await db.insert(pipelineStepResults).values({
		depth: 0,
		displayOrder: row.sequenceNumber,
		phase: 'step',
		sessionId: SESSION_ID,
		startedAt: 1,
		status: 'failed',
		stepName: row.id,
		stepType: 'aidd-cli',
		...row,
	});
}

// A managed step whose run finished, marked as owing a hook's boundary check, with its post-hook row.
async function seedOwedCheck(db: WebDatabase, hookStatus: 'completed' | 'running') {
	await seedSession(db, PROJECT, 2);
	await insertRun(db, 'run_seed', undefined, PROJECT);
	await seedRow(db, {
		failureKind: 'boundary-pending',
		id: 'one',
		runId: 'run_seed',
		sequenceNumber: 1,
		status: 'running',
	});
	await seedRow(db, {
		displayOrder: 2,
		id: 'one-post',
		parentStepResultId: 'one',
		phase: 'post-hook',
		sequenceNumber: 1,
		status: hookStatus,
		stepType: 'hook',
	});
}

// Restarts the session as the web panel does: the reconciler says where to resume, and the real
// session executor carries on from there and terminalizes the session.
async function restart(
	h: ReturnType<typeof boundaryHarness>,
	top: RecipeDefinition,
	projectDir = PROJECT,
) {
	const session = (
		await h.db.select().from(pipelineSessions).where(eq(pipelineSessions.id, SESSION_ID))
	)[0];
	if (!session) throw new Error('session missing');
	const resolution = await h.lifecycle.deriveResumeResolution(session);
	await new PipelineSessionExecutor({
		broadcast: new BroadcastService({ broadcast: () => {} } as unknown as WebSocketHub),
		db: h.db,
		forceStopFlags: new Set(),
		lifecycle: h.lifecycle,
		report: new ReportBuilder(h.db),
		stepExecutor: h.executor,
		stopFlags: new Set(),
	}).resume(top, metadataContext(projectDir, resolution.displayOrder), resolution);
	const ended = await h.db
		.select()
		.from(pipelineSessions)
		.where(eq(pipelineSessions.id, SESSION_ID));
	return { resolution, status: ended[0]?.status };
}

describe('a write-boundary failure survives a restart', () => {
	test('a marked top-level failure written just before the restart ends the session', async () => {
		// A real git project, so a resume that wrongly advanced would launch the next step.
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir);
		try {
			await seedSession(h.db, projectDir, 2);
			await seedRow(h.db, {
				errorMessage: 'Post-hook: wrote outside .aidd/: outside.txt',
				failureKind: 'write-boundary',
				id: 'one',
				sequenceNumber: 1,
			});
			const { resolution, status } = await restart(h, TOP, projectDir);
			expect(resolution.boundaryFailure?.errorMessage).toContain('outside.txt');
			expect(h.launched).toEqual([]);
			expect(status).not.toBe('running');
			expect(status).not.toBe('completed');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('an unmarked failure that exited 76 still continues as before', async () => {
		// A real git project, so the next step's own boundary snapshot can be taken.
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir);
		try {
			await seedSession(h.db, projectDir, 2);
			await seedRow(h.db, { exitCode: 76, id: 'one', sequenceNumber: 1, stepType: 'shell' });
			const { resolution } = await restart(h, TOP, projectDir);
			expect(resolution.boundaryFailure).toBeUndefined();
			expect(h.launched).toEqual(['two']);
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a marked child of an in-flight recipe-ref stops the resumed parent', async () => {
		const child = recipe('child', [
			managed('inner', { onFailure: 'continue' }),
			managed('inner-two'),
		]);
		const top = recipe('recipe', [
			{
				configJson: { recipeName: 'child' },
				id: 'wrap',
				name: 'wrap',
				onFailure: 'continue',
				stepType: 'recipe-ref',
			},
			managed('after'),
		]);
		const h = boundaryHarness(PROJECT, { child });
		try {
			await seedSession(h.db, PROJECT, 2);
			await seedRow(h.db, {
				id: 'wrap',
				sequenceNumber: 1,
				status: 'running',
				stepType: 'recipe-ref',
			});
			await seedRow(h.db, {
				depth: 1,
				displayOrder: 2,
				failureKind: 'write-boundary',
				id: 'inner',
				parentStepResultId: 'wrap',
				sequenceNumber: 1,
			});
			const { resolution } = await restart(h, top);
			expect(resolution.inFlightStep).toMatchObject({
				action: 'resume-recipe',
				previousChildResult: { failureKind: 'write-boundary' },
			});
			expect(h.launched).toEqual([]);
			const wrapper = (await h.db.select().from(pipelineStepResults)).find(
				(r) => r.id === 'wrap',
			);
			expect(wrapper?.failureKind).toBe('write-boundary');
		} finally {
			h.sqlite.close();
		}
	});

	test("a re-attached managed run whose CLI exited 76 is marked, and continue doesn't pass it", async () => {
		const h = boundaryHarness(PROJECT);
		try {
			await seedSession(h.db, PROJECT, 2);
			await insertRun(h.db, 'run_seed', 76, PROJECT);
			await seedRow(h.db, {
				id: 'one',
				runId: 'run_seed',
				sequenceNumber: 1,
				status: 'running',
			});
			await restart(h, TOP);
			expect(h.launched).toEqual([]);
			const row = (await h.db.select().from(pipelineStepResults)).find((r) => r.id === 'one');
			expect(row?.failureKind).toBe('write-boundary');
		} finally {
			h.sqlite.close();
		}
	});

	// The two windows Roger named: the hook's own row still running, and the hook's row already
	// finished with its boundary check not yet done. Only the marker on the step row tells them apart
	// from a step that is safe to resume.
	for (const hookStatus of ['running', 'completed'] as const) {
		test(`a step still owed a hook check (hook row ${hookStatus}) fails as unverified, not resumed`, async () => {
			const h = boundaryHarness(PROJECT);
			try {
				await seedOwedCheck(h.db, hookStatus);
				const { resolution } = await restart(h, TOP);
				expect(resolution.inFlightStep).toMatchObject({
					action: 'fail',
					failureKind: 'write-boundary',
				});
				expect(h.launched).toEqual([]);
				const rows = await h.db.select().from(pipelineStepResults);
				const step = rows.find((r) => r.id === 'one');
				expect(step?.failureKind).toBe('write-boundary');
				expect(step?.errorMessage).toContain('write-boundary check');
				expect(rows.find((r) => r.id === 'one-post')?.status).not.toBe('running');
			} finally {
				h.sqlite.close();
			}
		});
	}

	test('a shell step whose dispatch violation was known before the restart is not continued past', async () => {
		const projectDir = await gitProject();
		const h = boundaryHarness(projectDir);
		try {
			await seedSession(h.db, projectDir, 2);
			await seedRow(h.db, {
				errorMessage: 'Metadata-only session wrote outside .aidd/: from-dispatch.txt',
				failureKind: 'write-boundary',
				id: 'one',
				sequenceNumber: 1,
				status: 'running',
				stepType: 'shell',
			});
			await restart(h, TOP, projectDir);
			expect(h.launched).toEqual([]);
			const step = (await h.db.select().from(pipelineStepResults)).find(
				(r) => r.id === 'one',
			);
			expect(step?.status).toBe('failed');
			expect(step?.failureKind).toBe('write-boundary');
			expect(step?.errorMessage).toContain('from-dispatch.txt');
		} finally {
			h.sqlite.close();
			await removeTempTree(projectDir);
		}
	});

	test('a second restart after the stranded rows were swept still finds the owed check', async () => {
		const h = boundaryHarness(PROJECT);
		try {
			await seedOwedCheck(h.db, 'running');
			const session = (await h.db.select().from(pipelineSessions))[0];
			if (!session) throw new Error('session missing');
			// The first restart sweeps the hook row, then stops before failing the step row.
			await h.lifecycle.deriveResumeResolution(session);
			const { resolution } = await restart(h, TOP);
			expect(resolution.inFlightStep).toMatchObject({
				action: 'fail',
				failureKind: 'write-boundary',
			});
			expect(h.launched).toEqual([]);
		} finally {
			h.sqlite.close();
		}
	});

	test('the failure_kind column is added, and rows that do not set it read NULL', async () => {
		const h = boundaryHarness(PROJECT);
		try {
			const columns = h.sqlite
				.query<{ name: string }, []>('PRAGMA table_info(pipeline_step_results)')
				.all()
				.map((column) => column.name);
			expect(columns).toContain('failure_kind');
			await seedSession(h.db, PROJECT, 1);
			await seedRow(h.db, { id: 'one', sequenceNumber: 1 });
			const row = (await h.db.select().from(pipelineStepResults))[0];
			expect(row?.failureKind).toBeNull();
		} finally {
			h.sqlite.close();
		}
	});
});
