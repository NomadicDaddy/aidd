import { describe, expect, test } from 'bun:test';

import {
	countOwnStepFailures,
	killedRunNarrative,
	stepFailedOnlyByStop,
} from '../../shared/src/pipeline/stepStop.ts';
import { stepStatusForRun, stoppedStepOutcome } from '../../backend/src/services/pipeline/types.ts';

// remediation-20261117-run-step-status-agrees-with-stopped-session, scope set by Alice (#55715).

describe('a step whose run its session stop killed', () => {
	test('reads stopped, without the generic killed narrative', () => {
		const outcome = stoppedStepOutcome(
			{ errorMessage: killedRunNarrative, exitCode: -1, ok: false, runStatus: 'killed' },
			null,
		);
		expect(outcome.status).toBe('stopped');
		expect(outcome.errorMessage).toBeUndefined();
		expect(outcome.exitCode).toBe(-1);
	});

	test('keeps a real error the run left', () => {
		const outcome = stoppedStepOutcome(
			{ errorMessage: 'provider error: rate limited', ok: false, runStatus: 'killed' },
			null,
		);
		expect(outcome.status).toBe('stopped');
		expect(outcome.errorMessage).toBe('provider error: rate limited');
	});

	test('still fails on a write-boundary violation, and says only that', () => {
		const outcome = stoppedStepOutcome(
			{ errorMessage: killedRunNarrative, ok: false, runStatus: 'killed' },
			'Metadata-only session wrote outside .aidd/: src/x.ts',
		);
		expect(outcome.status).toBe('failed');
		expect(outcome.errorMessage).toBe('Metadata-only session wrote outside .aidd/: src/x.ts');
	});

	test('leaves the other run outcomes under a stop as they were', () => {
		expect(stoppedStepOutcome({ ok: true, runStatus: 'completed' }, null).status).toBe(
			'completed',
		);
		expect(stoppedStepOutcome({ ok: false, runStatus: 'stopped' }, null).status).toBe(
			'stopped',
		);
		expect(
			stoppedStepOutcome(
				{ errorMessage: 'tests failed', ok: false, runStatus: 'failed' },
				null,
			),
		).toMatchObject({ errorMessage: 'tests failed', status: 'failed' });
		expect(stoppedStepOutcome({ ok: true, runStatus: 'completed' }, 'wrote x').status).toBe(
			'failed',
		);
	});

	test('outside the stop path, a killed run is still a failed step', () => {
		// Resume reconciliation and every other caller: that kill was not the operator's stop.
		expect(stepStatusForRun('killed')).toBe('failed');
	});
});

describe('stored rows from before the fix', () => {
	const old = 'Pipeline session was stopped while waiting for run run_1787_abc to finish.';

	test('a failed step in a stopped session with an exact stop narrative was the stop', () => {
		expect(
			stepFailedOnlyByStop({ errorMessage: killedRunNarrative, status: 'failed' }, 'stopped'),
		).toBe(true);
		expect(stepFailedOnlyByStop({ errorMessage: old, status: 'failed' }, 'stopped')).toBe(true);
	});

	test('anything else is not: other text, a boundary suffix, another session status', () => {
		const withBoundary = `${killedRunNarrative}; Metadata-only session could not be checked`;
		expect(
			stepFailedOnlyByStop({ errorMessage: withBoundary, status: 'failed' }, 'stopped'),
		).toBe(false);
		expect(
			stepFailedOnlyByStop({ errorMessage: 'provider error', status: 'failed' }, 'stopped'),
		).toBe(false);
		expect(
			stepFailedOnlyByStop({ errorMessage: killedRunNarrative, status: 'failed' }, 'failed'),
		).toBe(false);
		expect(stepFailedOnlyByStop({ errorMessage: `${old} `, status: 'failed' }, 'stopped')).toBe(
			false,
		);
	});

	test('own failures count everything failed except the stop-caused rows', () => {
		const steps = [
			{ errorMessage: killedRunNarrative, status: 'failed' },
			{ errorMessage: 'provider error', status: 'failed' },
			{ errorMessage: null, status: 'completed' },
			{ errorMessage: null, status: 'stopped' },
		];
		expect(countOwnStepFailures(steps, 'stopped')).toBe(1);
		expect(countOwnStepFailures(steps.slice(0, 1), 'stopped')).toBe(0);
	});
});
