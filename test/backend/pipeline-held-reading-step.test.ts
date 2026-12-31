import { describe, expect, test } from 'bun:test';
import { dirname, join } from 'node:path';

import type { RecipeStepDefinition } from '../../backend/src/types.ts';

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
});
