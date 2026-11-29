import { describe, expect, test } from 'bun:test';
import type { SelectedWork } from 'aidd-shared/modes/types';
import { metricsFromEvents } from 'aidd-shared/orchestrator/result';

import { runComplexityFastPath } from '../../cli/src/orchestrator/triumvirate/complexity-fast-path.ts';
import type { StageRunResult } from '../../cli/src/orchestrator/triumvirate/types.ts';
import { classifyComplexity } from '../../shared/src/orchestrator/complexity.ts';
import { plan, rootDir } from './_helpers/orchestrator-fixture.ts';

describe('classifyComplexity', () => {
	test('low when no deps and short text', () => {
		expect(classifyComplexity({ dependencyCount: 0, textLength: 50 })).toBe('low');
	});

	test('medium with one dependency', () => {
		expect(classifyComplexity({ dependencyCount: 1, textLength: 50 })).toBe('medium');
	});

	test('medium with a moderately long brief', () => {
		expect(classifyComplexity({ dependencyCount: 0, textLength: 500 })).toBe('medium');
	});

	test('high with many deps and a long brief', () => {
		expect(classifyComplexity({ dependencyCount: 3, textLength: 1500 })).toBe('high');
	});

	test('high when a single signal is extreme (3x threshold)', () => {
		expect(classifyComplexity({ dependencyCount: 3, textLength: 0 })).toBe('medium');
		expect(classifyComplexity({ dependencyCount: 0, textLength: 1200 })).toBe('medium');
		expect(classifyComplexity({ dependencyCount: 3, textLength: 1200 })).toBe('high');
	});

	test('respects custom thresholds', () => {
		expect(
			classifyComplexity(
				{ dependencyCount: 0, textLength: 100 },
				{ depsMedium: 5, textMedium: 50 },
			),
		).toBe('medium');
	});
});

const tieringPlan = plan(rootDir, [
	'--triumvirate',
	'--secondary-cli',
	'native',
	'--overseer-cli',
	'native',
	'--complexity-tiering',
]);

function primaryStage(): StageRunResult {
	const metrics = metricsFromEvents([]);
	const at = '2026-01-01T00:00:00.000Z';
	return {
		artifact: {
			assistantText: '',
			backend: 'native',
			cwdKind: 'planning_mirror',
			durationMs: 0,
			endedAt: at,
			exitCode: 0,
			metrics,
			promptChars: 0,
			role: 'primary',
			selectedWork: {},
			stage: 'primary',
			startedAt: at,
			transcript: '',
		},
		completionCommittedDuringGrace: false,
		completionFinalizedBeforeBackendExit: false,
		flailingDetected: false,
		metrics,
		result: { events: [], exitCode: 0, filesModified: [], transcript: '' },
		wallClockTimedOut: false,
	};
}

/**
 * Which way runComplexityFastPath sends a piece of work. Low-complexity work takes the fast path;
 * the run's wall-clock budget is already spent here (it started at epoch 0), so the fast path
 * halts before execution and no backend ever runs. Anything else returns to the full panel.
 */
async function route(work: SelectedWork): Promise<'fast path' | 'full panel'> {
	const result = await runComplexityFastPath(
		{
			backendFactory: () => {
				throw new Error('no backend runs in this test');
			},
			compiledPrompt: '',
			plan: tieringPlan,
			runStartedAtMs: 0,
			work,
		},
		primaryStage(),
		'Primary plan',
		{},
		metricsFromEvents([]),
	);
	return result === undefined ? 'full panel' : 'fast path';
}

function featureWork(description: string, data: Record<string, unknown>): SelectedWork {
	return { data: { id: 'feature-1-thing', ...data }, description, id: 'feature-1-thing' };
}

describe('complexity signals from selected work', () => {
	test('a short feature with no dependencies takes the fast path', async () => {
		expect(await route(featureWork('Fix a typo.', { title: 'Typo' }))).toBe('fast path');
	});

	test('a declared dependency sends the work to the full panel', async () => {
		expect(
			await route(featureWork('Fix a typo.', { dependencies: ['a'], title: 'Typo' })),
		).toBe('full panel');
	});

	test('the title and description lengths count together', async () => {
		const description = 'x'.repeat(300);
		expect(await route(featureWork(description, { title: 'y'.repeat(50) }))).toBe('fast path');
		expect(await route(featureWork(description, { title: 'y'.repeat(150) }))).toBe(
			'full panel',
		);
	});

	test('work with no feature record is measured by its description alone', async () => {
		expect(await route({ description: 'x'.repeat(399), id: 'todo-1' })).toBe('fast path');
		expect(await route({ description: 'x'.repeat(400), id: 'todo-1' })).toBe('full panel');
	});
});
