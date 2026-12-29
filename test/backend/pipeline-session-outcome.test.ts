import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { RecipeDefinition } from '../../backend/src/types.ts';
import type { SessionOutcome } from '../../shared/src/pipeline/sessionOutcomeLabels.ts';

import { pipelineStepResults } from '../../backend/src/db/schema.ts';
import { dumpSessionMetrics } from '../../backend/src/services/pipeline/sessionMetricsDump.ts';
import { sessionMetricsFilePath } from '../../backend/src/services/pipeline/sessionMetricsPath.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import {
	context,
	insertRun,
	noWorkPipeline,
	type NoWorkPipeline,
	RECIPE,
	resume,
	type RunEnding,
	seedSession,
	seedStepRow,
	SESSION_ID,
	stepRows,
} from './_helpers/no-work-pipeline.ts';

const PARKED: RunEnding = {
	summary:
		'coding parked add-login (live verification blocked); 2 incomplete feature(s) remain; parked_work: add-login was parked, not completed',
};
const SKIPPED = 'Skipped: Run coding parked add-login and changed nothing';
const DECISION = 'add-login is parked: live verification blocked.';

interface Ledger {
	commitsCreated?: { hash: string }[];
	totals?: { commitsCreated: number };
}

async function writeLedger(projectDir: string, line: Ledger): Promise<void> {
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	const lines = ['run_1', 'run_launched_1'].map((runId) => JSON.stringify({ runId, ...line }));
	await writeFile(join(projectDir, '.aidd', 'runs.jsonl'), `${lines.join('\n')}\n`);
}

async function writeRecord(projectDir: string, status: string): Promise<void> {
	const dir = join(projectDir, '.aidd', 'features', 'add-login');
	await mkdir(dir, { recursive: true });
	const record = { id: 'add-login', passes: status === 'completed', status, title: 'Add login' };
	await writeFile(join(dir, 'feature.json'), JSON.stringify(record));
}

// A project whose coding run ended this way, with this line in its run ledger and the record it
// parked still waiting.
async function withPipeline(
	coding: RunEnding,
	ledger: Ledger | undefined,
	use: (h: NoWorkPipeline) => Promise<void>,
): Promise<void> {
	const projectDir = await testTempDir('aidd-session-outcome-');
	if (ledger !== undefined) await writeLedger(projectDir, ledger);
	await writeRecord(projectDir, 'waiting_approval');
	const h = noWorkPipeline(projectDir, coding);
	try {
		await use(h);
	} finally {
		h.sqlite.close();
		await removeTempTree(projectDir);
	}
}

async function metrics(h: NoWorkPipeline): Promise<Record<string, unknown>> {
	const path = sessionMetricsFilePath(h.projectPath, SESSION_ID);
	return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

const finish = (h: NoWorkPipeline) =>
	h.lifecycle.finishSession(SESSION_ID, 'completed', Date.now(), undefined);

async function expectParkedEnd(h: NoWorkPipeline): Promise<void> {
	expect(h.launched.filter((mode) => mode !== 'coding')).toEqual([]);
	const rows = await stepRows(h.db);
	expect(rows.map((row) => row.status)).toEqual(['completed', 'skipped', 'skipped', 'skipped']);
	await finish(h);
	expect(await metrics(h)).toMatchObject({
		outcome: 'waits_for_decision',
		outcomeReason: DECISION,
		parkedRecords: ['add-login'],
		status: 'completed',
	});
	expect((await h.report.getSession(SESSION_ID))?.outcome?.kind).toBe('waits_for_decision');
}

describe('a coding step that parked its record', () => {
	const NO_COMMIT = { commitsCreated: [], totals: { commitsCreated: 0 } };

	test('and changed nothing ends the recipe, and the session waits for a decision', async () => {
		await withPipeline(PARKED, NO_COMMIT, async (h) => {
			await seedSession(h);
			await h.executor.executeRecipeSteps(RECIPE, context(h));
			const later = (await stepRows(h.db)).slice(1);
			expect(later.map((row) => row.outputSummary)).toEqual([SKIPPED, SKIPPED, SKIPPED]);
			await expectParkedEnd(h);
		});
	});

	test('ends the same way when a restart came before or during the skips', async () => {
		for (const written of [0, 1]) {
			await withPipeline(PARKED, NO_COMMIT, async (h) => {
				await seedSession(h);
				await insertRun(h.db, h.projectPath, 'run_1', PARKED);
				await seedStepRow(h.db, 1, 'completed', 'run_1');
				if (written === 1) await seedStepRow(h.db, 2, 'skipped', null);
				expect(await resume(h)).toEqual({ ok: true, stopped: false });
				expect((await stepRows(h.db)).at(-1)?.outputSummary).toBe(SKIPPED);
				await expectParkedEnd(h);
			});
		}
	});

	// What it left still needs its review, remediation and documents, live and after a restart.
	const LEFT: [string, RunEnding, Ledger | undefined][] = [
		['a commit', {}, { commitsCreated: [{ hash: 'abc1234' }] }],
		[
			'a commit the ledger only counts',
			{},
			{ commitsCreated: [], totals: { commitsCreated: 1 } },
		],
		['merged work', { worktreeMergeStatus: 'merged' }, NO_COMMIT],
		['held work', { worktreeMergeStatus: 'held' }, NO_COMMIT],
		['changed files', { filesChanged: 2 }, NO_COMMIT],
		[
			'uncommitted files',
			{ summary: `${PARKED.summary}; uncommitted_source_files: this run left 1` },
			NO_COMMIT,
		],
		['no ledger line to say', {}, undefined],
	];
	for (const [what, ending, ledger] of LEFT) {
		test(`and left ${what} skips nothing`, async () => {
			await withPipeline({ ...PARKED, ...ending }, ledger, async (h) => {
				await seedSession(h);
				await h.executor.executeRecipeSteps(RECIPE, context(h));
				expect(h.launched).toEqual(['coding', 'directive', 'directive', 'directive']);
			});
			await withPipeline({}, ledger, async (h) => {
				await seedSession(h);
				await insertRun(h.db, h.projectPath, 'run_1', { ...PARKED, ...ending });
				await seedStepRow(h.db, 1, 'completed', 'run_1');
				await resume(h);
				expect(h.launched).toEqual(['directive', 'directive', 'directive']);
			});
		});
	}

	test('skips nothing in a step without the option', async () => {
		const [first, ...rest] = RECIPE.steps;
		if (!first) throw new Error('no first step');
		const recipe: RecipeDefinition = {
			...RECIPE,
			steps: [{ ...first, configJson: {} }, ...rest],
		};
		await withPipeline(PARKED, NO_COMMIT, async (h) => {
			await seedSession(h);
			await h.executor.executeRecipeSteps(recipe, context(h));
			expect(h.launched).toHaveLength(4);
			await finish(h);
			expect((await metrics(h)).outcome).toBe('waits_for_decision');
		});
	});
});

describe('the outcome of a session', () => {
	test('is in no metrics file written while the session runs', async () => {
		await withPipeline(PARKED, undefined, async (h) => {
			await seedSession(h);
			await insertRun(h.db, h.projectPath, 'run_1', PARKED);
			await seedStepRow(h.db, 1, 'completed', 'run_1');
			await dumpSessionMetrics(h.report, SESSION_ID, h.projectPath);
			const running = await metrics(h);
			expect(running.status).toBe('running');
			for (const key of ['outcome', 'outcomeReason', 'parkedRecords'])
				expect(running).not.toHaveProperty(key);
			expect((await h.report.getSession(SESSION_ID))?.outcome).toBeNull();
		});
	});

	test('is written although somebody has the file open, with nothing left beside it', async () => {
		await withPipeline({}, undefined, async (h) => {
			await seedSession(h);
			const path = sessionMetricsFilePath(h.projectPath, SESSION_ID);
			await dumpSessionMetrics(h.report, SESSION_ID, h.projectPath);
			const reader = await open(path);
			try {
				await finish(h);
				expect((await metrics(h)).outcome).toBe('done');
				expect(await readdir(dirname(path))).toEqual(['metrics.json']);
			} finally {
				await reader.close();
			}
		});
	});

	test('is written by a stop with no execution to end the session', async () => {
		await withPipeline({}, undefined, async (h) => {
			await seedSession(h);
			await insertRun(h.db, h.projectPath, 'run_1', {});
			await seedStepRow(h.db, 1, 'completed', 'run_1');
			expect(await h.lifecycle.stopSession(SESSION_ID)).toBe('stopped');
			expect(await metrics(h)).toMatchObject({ outcome: 'stopped', status: 'stopped' });
		});
	});

	// Nothing is stored, so a session that ended before there were outcomes has one all the same.
	test('is worked out for a session that ended before there were any', async () => {
		await withPipeline({}, undefined, async (h) => {
			await seedSession(h, { completedAt: 5, status: 'completed' });
			await insertRun(h.db, h.projectPath, 'run_1', PARKED);
			await seedStepRow(h.db, 1, 'completed', 'run_1');
			const expected: SessionOutcome = {
				kind: 'waits_for_decision',
				parkedRecords: ['add-login'],
				reason: DECISION,
			};
			expect((await h.report.getSession(SESSION_ID))?.outcome).toEqual(expected);
			expect((await h.report.listSessions()).items[0]?.outcome).toEqual(expected);
			expect((await h.report.getReport(SESSION_ID))?.session.outcome).toEqual(expected);
		});
	});

	test('stops waiting once the parked record is decided or gone, not when it cannot be read', async () => {
		await withPipeline({}, undefined, async (h) => {
			await seedSession(h, { completedAt: 5, status: 'completed' });
			await insertRun(h.db, h.projectPath, 'run_1', PARKED);
			await seedStepRow(h.db, 1, 'completed', 'run_1');
			const kind = async () => (await h.report.getSession(SESSION_ID))?.outcome?.kind;
			for (const status of ['blocked', 'waiting_approval', 'awaiting_acceptance']) {
				await writeRecord(h.projectPath, status);
				expect(await kind()).toBe('waits_for_decision');
			}
			for (const status of ['backlog', 'deferred', 'completed']) {
				await writeRecord(h.projectPath, status);
				expect(await kind()).toBe('done');
			}
			const records = join(h.projectPath, '.aidd', 'features');
			await removeTempTree(join(records, 'add-login'));
			expect(await kind()).toBe('done');
			// Damaged or out of reach is not decided.
			await writeRecord(h.projectPath, 'waiting_approval');
			await writeFile(join(records, 'add-login', 'feature.json'), '{"id": "add-lo');
			expect(await kind()).toBe('waits_for_decision');
			await removeTempTree(records);
			expect(await kind()).toBe('waits_for_decision');
			// Something is there, and it can't be listed.
			await writeFile(records, 'no folder');
			expect(await kind()).toBe('waits_for_decision');
		});
	});

	test('hides a key in a stored error, of the session and of a step', async () => {
		await withPipeline({}, undefined, async (h) => {
			const key = `sk-${'a1B2'.repeat(6)}`;
			await seedSession(h, {
				completedAt: 5,
				errorMessage: `refused ${key}`,
				status: 'failed',
			});
			await seedStepRow(h.db, 1, 'failed', null);
			await h.db.update(pipelineStepResults).set({ errorMessage: `refused ${key}` });
			const report = await h.report.getReport(SESSION_ID);
			for (const shown of [
				report?.session.errorMessage,
				report?.stepResults[0]?.errorMessage,
			])
				expect(shown).toBe('refused [REDACTED]');
		});
	});

	test('is ready for review from the run itself when no pin can be read', async () => {
		await withPipeline({}, undefined, async (h) => {
			await seedSession(h, { completedAt: 5, status: 'completed' });
			await insertRun(h.db, h.projectPath, 'run_1', {
				worktreeBranch: 'aidd/run-run_1',
				worktreeMergeStatus: 'held',
			});
			await seedStepRow(h.db, 1, 'completed', 'run_1');
			// The project is no git repository, so its held pins can't be listed.
			expect((await h.report.getSession(SESSION_ID))?.outcome).toMatchObject({
				kind: 'ready_for_review',
				reason: 'Built, and kept apart until somebody has looked at it.',
			});
		});
	});

	test('does not bring back a project folder that is gone', async () => {
		await withPipeline({}, undefined, async (h) => {
			const gone = join(h.projectPath, 'gone');
			await seedSession(h, { projectPath: gone });
			await finish(h);
			expect(existsSync(gone)).toBe(false);
		});
	});
});
