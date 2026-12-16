import { describe, expect, test } from 'bun:test';

import {
	classifyWebRun,
	classifyWebRunTelemetryBucket,
	isParkedStopReason,
	type WebRunOutcomeInput,
} from '../../shared/src/runs/outcome.ts';

// remediation-20261215-merge-back-staged-reference-refusal-is-reported: a refused staged-reference
// landing is a park of its own, never shown as a merge to resolve by hand.

describe('a refused staged-reference landing', () => {
	test('classifies as its own park, not a merge to resolve', () => {
		const run: WebRunOutcomeInput = {
			exitCode: 77,
			status: 'waiting_approval',
			stopReason: 'staged_reference_landing_refused',
		};
		const outcome = classifyWebRun(run);
		expect(outcome.label).toBe('Parked: staged reference');
		expect(outcome.title).not.toContain('manual resolution');
		expect(outcome.tone).toBe('amber');
		expect(classifyWebRunTelemetryBucket(run)).toBe('warnings');
	});

	test('is one of the parked stop reasons the heartbeat and the history view share', () => {
		for (const reason of [
			'merge_conflict_parked',
			'metadata_conflict_parked',
			'staged_reference_landing_refused',
		]) {
			expect(isParkedStopReason(reason)).toBe(true);
		}
		for (const reason of ['blocked', 'exit_error', undefined]) {
			expect(isParkedStopReason(reason)).toBe(false);
		}
	});
});
