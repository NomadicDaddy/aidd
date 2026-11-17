import type { FeatureValidationResult } from 'aidd-shared/metadata/features';
import type { ModeContext } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import { describe, expect, test } from 'bun:test';

import { createValidateMode } from '../../cli/src/modes/validate.ts';

// A validate run on a project whose records are valid but whose roadmap still has problems ended
// "validate found no feature contract issues", which read as nothing left to fix (#56618).
function contextWith(result: FeatureValidationResult): ModeContext {
	return { store: { validateFeatures: async () => result } } as unknown as ModeContext;
}

const skipped = { exitCode: 0, skipped: true } as unknown as AgentRunResult;
const plan = { mode: 'validate' } as unknown as RunPlan;

describe('validate mode — a clean run still counts what remains', () => {
	test('roadmap problems on a valid project are named in the summary', async () => {
		const mode = createValidateMode(plan);
		const context = contextWith({
			issues: [],
			total: 2,
			valid: true,
			warnings: [
				{ id: 'notes-page', message: 'placed ahead', path: '.aidd/roadmap.json' },
				{
					id: 'roadmap-milestones-keyed-by-name',
					message: 'placed ahead',
					path: '.aidd/roadmap.json',
				},
			],
		});
		expect((await mode.selectWork(context)).kind).toBe('none');
		const result = await mode.processResult(context, skipped);
		expect(result.summary).toBe(
			'feature validation passed with 2 roadmap problem(s): 2 feature file(s) valid; check-features lists each',
		);
	});

	test('a project with nothing to report says only that it passed', async () => {
		const mode = createValidateMode(plan);
		const context = contextWith({ issues: [], total: 3, valid: true });
		await mode.selectWork(context);
		expect((await mode.processResult(context, skipped)).summary).toBe(
			'feature validation passed: 3 feature file(s) valid',
		);
	});
});
