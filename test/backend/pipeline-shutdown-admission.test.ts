import { describe, expect, test } from 'bun:test';

import type { RecipeDefinition } from '../../backend/src/types.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { makeStopHarness, waitFor } from './_helpers/pipeline-stop-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// Web shutdown closes pipeline admission first, so no new or resumed session starts; a session
// already running carries on, and any recording it makes after the seal journals its intent.

const oneRunStep: Omit<RecipeDefinition, 'parameters'> = {
	id: 'one_run',
	name: 'One run',
	steps: [{ configJson: { prompt: 'Work.' }, id: 'work', name: 'Work', stepType: 'aidd-cli' }],
};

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
});
