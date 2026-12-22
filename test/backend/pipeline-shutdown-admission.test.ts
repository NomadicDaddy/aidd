import { describe, expect, test } from 'bun:test';

import type { RecipeDefinition } from '../../backend/src/types.ts';

import { pipelineSessions } from '../../backend/src/db/schema.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { makeStopHarness, waitFor } from './_helpers/pipeline-stop-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// Web shutdown closes pipeline admission first, so no new or resumed session starts; a session
// already running carries on, and any recording it makes after the seal journals its intent.

const oneRunStep: Omit<RecipeDefinition, 'parameters'> = {
	id: 'one_run',
	name: 'One run',
	steps: [{ configJson: { prompt: 'Work.' }, id: 'work', name: 'Work', stepType: 'aidd-cli' }],
};

// A promise the test opens by hand, to hold a launch at one await.
function gate(): { open: () => void; wait: Promise<void> } {
	let open = () => {};
	const wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, wait };
}

describe('pipeline admission at shutdown', () => {
	test('closed admission refuses a new session and leaves a running one to finish', async () => {
		const workspace = await testTempDir('aidd-pipeline-admission-');
		const harness = await makeStopHarness(workspace);
		try {
			const running = await harness.launch(oneRunStep);
			await waitFor(
				async () => (await harness.steps(running.id))[0]?.runId === 'run_1',
				'run 1',
			);

			harness.pipelineService.closeAdmission();
			await expect(
				harness.launch({ ...oneRunStep, id: 'late', name: 'Late' }),
			).rejects.toThrow('shutting down');
			harness.runs.finish('run_1', { exitCode: 0, status: 'completed' });
			await waitFor(
				async () => (await harness.session(running.id))?.status === 'completed',
				'the running session to finish',
			);
		} finally {
			harness.dispose();
			await removeTempTree(workspace);
		}
	});

	test('a launch still preparing when admission closes claims no session', async () => {
		const workspace = await testTempDir('aidd-pipeline-admission-');
		const harness = await makeStopHarness(workspace);
		try {
			await harness.recipeService.writeRecipe({ ...oneRunStep, parameters: [] });
			const held = gate();
			const reached = gate();
			const readRecipe = harness.recipeService.readRecipe.bind(harness.recipeService);
			harness.recipeService.readRecipe = async (id) => {
				reached.open();
				await held.wait;
				return readRecipe(id);
			};
			const launch = harness.pipelineService.launchRecipe({
				initiator: 'operator',
				launcher: TEST_LAUNCHER,
				projectDir: harness.projectDir,
				recipeId: oneRunStep.id,
			});
			await reached.wait;
			harness.pipelineService.closeAdmission();
			held.open();
			await expect(launch).rejects.toThrow('shutting down');
			expect(await harness.db.select().from(pipelineSessions)).toEqual([]);
		} finally {
			harness.dispose();
			await removeTempTree(workspace);
		}
	});

	test('a launch whose claim is written when admission closes carries on like a running session', async () => {
		const workspace = await testTempDir('aidd-pipeline-admission-');
		const harness = await makeStopHarness(workspace);
		try {
			await harness.recipeService.writeRecipe({ ...oneRunStep, parameters: [] });
			const held = gate();
			const reached = gate();
			const recordStart = harness.telemetryService.recordStart.bind(harness.telemetryService);
			harness.telemetryService.recordStart = async (input) => {
				reached.open();
				await held.wait;
				return recordStart(input);
			};
			const launch = harness.pipelineService.launchRecipe({
				initiator: 'operator',
				launcher: TEST_LAUNCHER,
				projectDir: harness.projectDir,
				recipeId: oneRunStep.id,
			});
			await reached.wait;
			harness.pipelineService.closeAdmission();
			held.open();
			const session = await launch;
			await waitFor(
				async () => (await harness.steps(session.id))[0]?.runId === 'run_1',
				'run 1',
			);
			harness.runs.finish('run_1', { exitCode: 0, status: 'completed' });
			await waitFor(
				async () => (await harness.session(session.id))?.status === 'completed',
				'the claimed session to finish',
			);
		} finally {
			harness.dispose();
			await removeTempTree(workspace);
		}
	});
});
