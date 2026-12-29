import { describe, expect, test } from 'bun:test';

import type { ModeResult } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import {
	createCliActiveRunRecord,
	EXT_PIPELINE_SESSION_ID_ENV,
} from 'aidd-shared/metadata/active-runs';
import { parseCliActiveRunRecord } from 'aidd-shared/metadata/active-runs/record';

import {
	accumulateIterationEvidence,
	createRunAccumulator,
} from '../../cli/src/orchestrator/run/run-accumulator.ts';
import { earlierParkedParts } from '../../cli/src/orchestrator/run/run-end-guard-findings.ts';
import { runRuntimeFields } from '../../cli/src/orchestrator/run/types.ts';
import { claimPipelineSession, pipelineSessionWarnings } from '../../cli/src/run-session.ts';

const ID = 'pipe_1700000000000_0a1b2c3d';

function plan(): RunPlan {
	return {
		backend: 'native',
		mode: 'coding',
		prompt: { phase: 'coding' },
		reasoningEffort: 'medium',
	} as RunPlan;
}

function claim(value: string | undefined): { env: NodeJS.ProcessEnv; plan: RunPlan } {
	const env = { [EXT_PIPELINE_SESSION_ID_ENV]: value };
	const claimed = plan();
	claimPipelineSession(claimed, env);
	return { env, plan: claimed };
}

function record(pipelineSessionId?: string) {
	return createCliActiveRunRecord({
		backend: 'native',
		mode: 'coding',
		model: undefined,
		pipelineSessionId,
		projectDir: 'D:/applications/demo',
		provider: undefined,
		reasoningEffort: 'medium',
	});
}

describe('the pipeline session a run belongs to', () => {
	test('is taken from the launcher and written on the ledger line', () => {
		const claimed = claim(ID);
		expect(runRuntimeFields(claimed.plan)).toMatchObject({ pipelineSessionId: ID });
		expect(pipelineSessionWarnings(claimed.plan)).toEqual([]);
		// Gone from the environment, so a run started from inside this one doesn't inherit it.
		expect(claimed.env).not.toHaveProperty(EXT_PIPELINE_SESSION_ID_ENV);
	});

	test('is dropped with one warning when it is not shaped like one', () => {
		const claimed = claim('../../somewhere');
		expect(runRuntimeFields(claimed.plan)).not.toHaveProperty('pipelineSessionId');
		const warnings = pipelineSessionWarnings(claimed.plan);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(EXT_PIPELINE_SESSION_ID_ENV);
		expect(warnings[0]).not.toContain('somewhere');
		expect(claimed.env).not.toHaveProperty(EXT_PIPELINE_SESSION_ID_ENV);
	});

	test('is absent, without a warning, for a run outside a session', () => {
		for (const value of [undefined, '']) {
			const claimed = claim(value);
			expect(runRuntimeFields(claimed.plan)).not.toHaveProperty('pipelineSessionId');
			expect(pipelineSessionWarnings(claimed.plan)).toEqual([]);
		}
	});

	test('is read back from an active record with it, without it, and with a bad one', () => {
		expect(parseCliActiveRunRecord(record(ID))?.pipelineSessionId).toBe(ID);
		const outside = parseCliActiveRunRecord(record());
		expect(outside).toBeDefined();
		expect(outside).not.toHaveProperty('pipelineSessionId');
		const bad = parseCliActiveRunRecord({ ...record(), pipelineSessionId: 7 });
		expect(bad?.id).toBeDefined();
		expect(bad).not.toHaveProperty('pipelineSessionId');
	});
});

describe('a record an earlier iteration parked', () => {
	const parked =
		'coding parked one (live verification blocked); 2 incomplete feature(s) remain; parked_work: one was parked, not completed';
	const iteration = (summary: string): ModeResult => ({ complete: false, summary });
	const nothing = { filesCreated: [], filesEdited: [] };

	test('is named at the end of the run, once, unless it was completed after all', () => {
		const acc = createRunAccumulator('run_1', 0);
		accumulateIterationEvidence(acc, nothing, iteration(parked));
		accumulateIterationEvidence(acc, nothing, iteration('coding completed two; 1 remain'));
		expect(earlierParkedParts(acc, 'coding completed two; 1 remain')).toEqual([
			'coding parked one (live verification blocked); parked_work: one was parked, not completed',
		]);
		expect(earlierParkedParts(acc, parked)).toEqual([]);
		acc.completedFeatures.add('one');
		expect(earlierParkedParts(acc, 'coding completed one')).toEqual([]);
	});
});
