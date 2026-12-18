import { describe, expect, test } from 'bun:test';

import type { RecipeDefinition } from '../../backend/src/types.ts';

import { testTempDir } from '../_helpers/temp.ts';
import { makeStopHarness, waitFor } from './_helpers/pipeline-stop-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// Web shutdown closes pipeline admission first, then waits, bounded, for the executions that
// outlive the listener: telemetry coverage seals only once nothing can still record.

const oneRunStep: Omit<RecipeDefinition, 'parameters'> = {
	id: 'one_run',
	name: 'One run',
	steps: [{ configJson: { prompt: 'Work.' }, id: 'work', name: 'Work', stepType: 'aidd-cli' }],
};

describe('pipeline admission at shutdown', () => {
	test('closed admission refuses a new session; the drain waits for a running one', async () => {
		const workspace = await testTempDir('aidd-pipeline-admission-');
		const harness = await makeStopHarness(workspace);
		try {
			expect(await harness.pipelineService.drainExecutions(10)).toBe(true);
			const running = await harness.launch(oneRunStep);
			await waitFor(
				async () => (await harness.steps(running.id))[0]?.runId === 'run_1',
				'run 1',
			);

			harness.pipelineService.closeAdmission();
			await expect(
				harness.launch({ ...oneRunStep, id: 'late', name: 'Late' }),
			).rejects.toThrow('shutting down');
			// The running session still holds its run: a bounded drain gives up.
			expect(await harness.pipelineService.drainExecutions(50)).toBe(false);

			harness.runs.finish('run_1', { exitCode: 0, status: 'completed' });
			expect(await harness.pipelineService.drainExecutions(10_000)).toBe(true);
		} finally {
			harness.dispose();
			await removeTempTree(workspace);
		}
	});
});
