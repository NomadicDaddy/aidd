import { describe, expect, test } from 'bun:test';

import type {
	PipelineSessionReport,
	PipelineStepResultRecord,
} from '../../frontend/src/api/types.ts';

import {
	sessionDisplayStatus,
	stepBadgeStatus,
	stepFailureReason,
} from '../../frontend/src/lib/pipelineSessionStatus.ts';
import { buildStepRows } from '../../frontend/src/lib/pipelineStepRows.ts';

// remediation-20261117-run-step-status-agrees-with-stopped-session: the Runs page and the session
// report present a stop the same way above and below, and a real failure under a stop stands out.

const killed = { errorMessage: 'Run finished with status killed', status: 'failed' as const };
const waited = {
	errorMessage:
		'Pipeline session was stopped while waiting for run run_1789837548293_04d31a9b to finish.',
	status: 'failed' as const,
};
const own = { errorMessage: 'provider error: rate limited', status: 'failed' as const };

describe('a step under a stopped session', () => {
	test('reads Stopped, with no red reason, when the stop alone ended it', () => {
		for (const step of [killed, waited]) {
			expect(stepBadgeStatus(step, 'stopped')).toBe('stopped');
			expect(stepFailureReason(step, 'stopped')).toBeNull();
		}
	});

	test('keeps Failed and its reason when it failed on its own', () => {
		expect(stepBadgeStatus(own, 'stopped')).toBe('failed');
		expect(stepFailureReason(own, 'stopped')).toBe('provider error: rate limited');
		// A boundary error appended to the stop narrative is not stop-only (Alice #55715).
		const boundary = {
			...killed,
			errorMessage: `${killed.errorMessage}; wrote outside .aidd/`,
		};
		expect(stepBadgeStatus(boundary, 'stopped')).toBe('failed');
	});

	test('is unchanged outside a stopped session', () => {
		expect(stepBadgeStatus(killed, 'failed')).toBe('failed');
		expect(stepFailureReason(killed, 'failed')).toBe('Run finished with status killed');
		expect(stepBadgeStatus({ errorMessage: null, status: 'running' }, 'stopping')).toBe(
			'stopping',
		);
	});
});

describe('the session badge', () => {
	test('reads Stopped with failures only for a stop with a failure of its own', () => {
		expect(sessionDisplayStatus({ ownStepFailures: 1, status: 'stopped' })).toBe(
			'stopped_with_failures',
		);
		expect(sessionDisplayStatus({ ownStepFailures: 0, status: 'stopped' })).toBe('stopped');
		expect(sessionDisplayStatus({ ownStepFailures: 2, status: 'failed' })).toBe('failed');
		expect(
			sessionDisplayStatus({ ownStepFailures: 1, status: 'completed_with_failures' }),
		).toBe('completed_with_failures');
	});
});

describe('the report rows', () => {
	test('carry the badge and the reason the stop rule gives', () => {
		const step = (id: string, fields: typeof killed): PipelineStepResultRecord =>
			({
				attemptKind: null,
				attemptNumber: null,
				completedAt: 2,
				depth: 0,
				displayOrder: Number(id),
				durationMs: 1,
				executionIdentity: null,
				exitCode: -1,
				id,
				outputSummary: null,
				parentStepResultId: null,
				phase: 'step',
				runId: null,
				sequenceNumber: Number(id),
				sessionId: 's',
				startedAt: 1,
				stepDefinitionId: null,
				stepName: `Step ${id}`,
				stepType: 'aidd-cli',
				...fields,
			}) as PipelineStepResultRecord;
		const report = {
			recipeSteps: [],
			session: { ownStepFailures: 1, status: 'stopped' },
			stepResults: [step('1', own), step('2', killed)],
		} as unknown as PipelineSessionReport;
		const rows = buildStepRows(report).filter((row) => row.kind === 'executed');
		expect(rows.map((row) => [row.badgeStatus, row.failureReason])).toEqual([
			['failed', 'provider error: rate limited'],
			['stopped', null],
		]);
	});
});
