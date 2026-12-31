import { describe, expect, test } from 'bun:test';
import { dirname, join } from 'node:path';

import type { RecipeStepDefinition } from '../../backend/src/types.ts';

import { pipelineSessions, pipelineStepResults } from '../../backend/src/db/schema.ts';
import { commitFile } from '../cli/_helpers/held-run-fixture.ts';
import {
	coding,
	ended,
	endRun,
	FAILED,
	type HeldPipeline,
	holdWork,
	launched,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// A step that only reads the held work, and that the recipe lets fail, is left out when it fails: the
// work it read is as good as before (held-work-says-what-to-look-at). Every other failure still ends
// the session.

const reading: RecipeStepDefinition = {
	configJson: { executionIntent: 'review-only', skillId: 'reader' },
	id: 'read',
	name: 'read',
	onFailure: 'continue',
	stepType: 'skill',
	whenHeld: 'only',
};
const SKILL =
	'---\nname: reader\ndescription: Reads the work.\nmetadata:\n    aidd-category: runtime\n---\n\n# Reader\n\nRead it.\n';
const WORK = { file: 'one.txt', record: 'one' };

async function readerAfterWork(
	h: HeldPipeline,
	step: RecipeStepDefinition,
	meanwhile: (dir: string) => Promise<unknown>,
	status: string,
) {
	await Bun.write(join(dirname(h.projectDir), 'root/skills/reader/SKILL.md'), SKILL);
	const recipe = { id: 'fix', name: 'Fix', steps: [coding('fix'), step] };
	const session = await h.launch(recipe, true);
	await launched(h, 1);
	const head = await holdWork(h, 1, WORK);
	await launched(h, 2);
	const { dir } = await pinOf(h);
	await meanwhile(dir);
	await endRun(h, 'run_2', session.id, FAILED);
	await ended(h, session.id, status);
	expect((await pinOf(h)).head).toBe(head);
	const row = (await h.steps(session.id)).find(({ stepName }) => stepName === 'read');
	return { row, session: await h.session(session.id) };
}

const nothing = async (): Promise<void> => undefined;

describe('a failed step that only reads held work', () => {
	test('is left out with its reason, and the session ends as if it had not run', async () => {
		await withHeldPipeline(async (h) => {
			const { row, session } = await readerAfterWork(h, reading, nothing, 'completed');
			expect(row).toMatchObject({ errorMessage: null, status: 'skipped' });
			expect(row?.outputSummary).toContain('The held work is as it was. ');
			expect(row?.outputSummary).toContain('it broke');
			expect(session).toMatchObject({ errorMessage: null, hold: 'closed' });
		});
	}, 60_000);

	test.each([
		['the recipe does not let it fail', { ...reading, onFailure: 'stop' as const }, nothing],
		[
			'it may write',
			{ ...reading, configJson: { ...reading.configJson, executionIntent: 'apply-changes' } },
			nothing,
		],
		[
			'it left a file in the copy',
			reading,
			(dir: string) => Bun.write(join(dir, 'half.txt'), 'half\n'),
		],
		[
			'it left a commit on the branch',
			reading,
			(dir: string) => commitFile(dir, 'more.txt', 'more\n'),
		],
	])(
		'ends the session when %s',
		async (_why, step, meanwhile) => {
			await withHeldPipeline(async (h) => {
				const run = readerAfterWork(h, step, meanwhile, 'completed_with_failures');
				expect((await run).row?.status).toBe('failed');
			});
		},
		60_000,
	);

	test('is left out after a web restart as well', async () => {
		await withHeldPipeline(async (h) => {
			const sessionId = 'pipe_restart';
			const who = { initiator: 'operator', launcher: TEST_LAUNCHER } as const;
			const request = { mode: 'coding', projectDir: h.projectDir } as const;
			const steps = [coding('fix'), reading];
			await h.recipeService.writeRecipe({ id: 'fix', name: 'Fix', parameters: [], steps });
			await h.runs.service.launchRun(request, { ...who, hold: { sessionId } });
			const startedAt = Date.now();
			await h.db.insert(pipelineSessions).values({
				currentStepIndex: 1,
				hold: 'open',
				id: sessionId,
				parametersJson: '{}',
				projectName: 'project',
				projectPath: h.projectDir,
				recipeId: 'fix',
				recipeName: 'Fix',
				startedAt,
				status: 'running',
				totalSteps: 2,
			});
			await holdWork(h, 1, WORK);
			const pin = await pinOf(h);
			await h.runs.service.launchRun(request, { ...who, hold: { pin, sessionId } });
			const row = {
				attemptKind: 'ordinary',
				attemptNumber: 1,
				sessionId,
				startedAt,
			} as const;
			await h.db.insert(pipelineStepResults).values([
				{
					...row,
					completedAt: startedAt,
					displayOrder: 1,
					id: 'step_fix',
					runId: 'run_1',
					sequenceNumber: 1,
					status: 'completed',
					stepDefinitionId: 'fix',
					stepName: 'fix',
					stepType: 'aidd-cli',
				},
				{
					...row,
					displayOrder: 2,
					id: 'step_read',
					runId: 'run_2',
					sequenceNumber: 2,
					status: 'running',
					stepDefinitionId: 'read',
					stepName: 'read',
					stepType: 'skill',
				},
			]);
			await h.pipelineService.resumeStaleSessions();
			await endRun(h, 'run_2', sessionId, FAILED);
			await ended(h, sessionId, 'completed');
			const read = (await h.steps(sessionId)).find(({ id }) => id === 'step_read');
			expect(read).toMatchObject({ errorMessage: null, status: 'skipped' });
			expect(read?.outputSummary).toContain('it broke');
		});
	}, 60_000);
});
