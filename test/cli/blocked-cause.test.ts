import type { AgentEvent } from 'aidd-shared/backends/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { describe, expect, test } from 'bun:test';

import { extractIterationDetails } from '../../cli/src/orchestrator/details.ts';
import {
	blockedCauseNote,
	buildFeatureBlockingContext,
} from '../../cli/src/orchestrator/run/blocking-context.ts';

// What a blocked run's summary blames (remediation-20261219-blocked-run-loses-its-commits, c7):
// keep.md's run_1797691685879_63422699 passed its last full gate and was then stopped by the
// provider's turn limit, but its summary listed every gate the agent had run as blocking, and the
// AI summary read that as "a validation gate failed".

const ISSUE = 'completion_marker_missing_or_unaccepted';

function gateRun(command: string, exitCode: number): AgentEvent[] {
	return [
		{ args: { command }, tool: 'bash', type: 'tool_call' },
		{ exitCode, result: exitCode === 0 ? 'ok' : 'failed', tool: 'bash', type: 'tool_result' },
	];
}

const turnLimit: AgentEvent = {
	meta: 'max turns reached: 500',
	reason: 'provider',
	type: 'error',
};

function cause(events: AgentEvent[], exitCode: number): string {
	const details = extractIterationDetails(events, exitCode);
	const gates = buildFeatureBlockingContext(details, ISSUE, 'now').commands;
	return blockedCauseNote(details, gates);
}

describe('a blocked summary names what ended the iteration', () => {
	test('a gate that failed and then passed is history, not a blocking gate', () => {
		const events = [...gateRun('bun run typecheck', 2), ...gateRun('bun run typecheck', 0)];
		const details = extractIterationDetails(events, orchestratorExitCodes.validationError);
		expect(details.failedCommands).toEqual(['bun run typecheck']);
		expect(details.commandsFailingAtEnd).toEqual([]);
		expect(buildFeatureBlockingContext(details, ISSUE, 'now').commands).toEqual([]);
	});

	test('green gates and a turn-limit stop read as the stop alone', () => {
		const events = [
			...gateRun('bun run lint', 1),
			...gateRun('bun run lint', 0),
			...gateRun('bun run smoke:qc', 0),
			turnLimit,
		];
		const note = cause(events, orchestratorExitCodes.providerError);
		expect(note).toBe('; backend stopped: max turns reached: 500');
		expect(note).not.toContain('blocking gate');
	});

	test('a gate whose last run failed is still named, after the stop', () => {
		const events = [
			...gateRun('bun run smoke:qc', 0),
			...gateRun('bun run smoke:qc', 1),
			turnLimit,
		];
		expect(cause(events, orchestratorExitCodes.providerError)).toBe(
			'; backend stopped: max turns reached: 500; blocking gate(s): bun run smoke:qc',
		);
	});

	test('with no backend stop, a red gate is named as before', () => {
		const events = gateRun('bun run test', 1);
		expect(cause(events, orchestratorExitCodes.validationError)).toBe(
			'; blocking gate(s): bun run test',
		);
	});
});
