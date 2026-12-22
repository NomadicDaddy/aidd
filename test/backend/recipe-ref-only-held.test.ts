import { describe, expect, test } from 'bun:test';

import type { ExecutionContext } from '../../backend/src/services/pipeline/types.ts';
import type { RecipeService } from '../../backend/src/services/recipeService.ts';
import type { TelemetryService } from '../../backend/src/services/telemetryService.ts';
import type { RecipeDefinition, RecipeStepDefinition } from '../../backend/src/types.ts';

import { RecipeRefHandler } from '../../backend/src/services/pipeline/recipeRefHandler.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// A step nested in a recipe-ref marked `whenHeld: "only"` may use {heldBase}, so the child recipe's
// context carries that, whether the wrapper runs now or resumes after a restart
// (worktree-hold-panel-and-recipe-stamp, Roger on 76a14a2e).

const INNER: RecipeDefinition = { id: 'inner', name: 'inner', parameters: [], steps: [] };

const CONTEXT: ExecutionContext = {
	depth: 0,
	displayOrder: 0,
	initiator: 'operator',
	launcher: TEST_LAUNCHER,
	lineage: ['outer'],
	parameters: {},
	projectDir: 'D:/nowhere',
	sessionId: 'session_1',
};

function handlerSeeing(seen: (boolean | undefined)[]): RecipeRefHandler {
	const record = async (_: RecipeDefinition, context: ExecutionContext) => {
		seen.push(context.onlyHeld);
		return { ok: true, stopped: false };
	};
	return new RecipeRefHandler({
		recipeService: { findRecipeByName: async () => INNER } as unknown as RecipeService,
		resumeRecipeSteps: record,
		runRecipeSteps: record,
		telemetryService: {
			recordCompletionByInvocationId: async () => undefined,
			recordStart: async () => undefined,
		} as unknown as TelemetryService,
	});
}

const RESUME = {
	action: 'resume-recipe' as const,
	childStartSequenceNumber: 1,
	resultId: 'step_1',
	runId: null,
	sequenceNumber: 1,
	startedAt: null,
	stepIndex: 0,
	stepType: 'recipe-ref',
};

const CASES: [string, boolean | undefined, RecipeStepDefinition['whenHeld'], boolean][] = [
	['an ordinary wrapper', undefined, undefined, false],
	['a wrapper marked only', undefined, 'only', true],
	['a wrapper marked skip', undefined, 'skip', false],
	['any wrapper inside one marked only', true, undefined, true],
];

describe('the context a recipe-ref gives its child recipe', () => {
	test.each(CASES)('%s', async (_, outer, whenHeld, want) => {
		const seen: (boolean | undefined)[] = [];
		const handler = handlerSeeing(seen);
		const config = { recipeName: 'inner' };
		const context = { ...CONTEXT, onlyHeld: outer };
		await handler.handle(config, context, 'step_1', whenHeld);
		await handler.resume(config, context, 'step_1', RESUME, whenHeld);
		expect(seen).toEqual([want, want]);
	});
});
