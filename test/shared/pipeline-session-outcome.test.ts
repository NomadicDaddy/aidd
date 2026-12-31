import { describe, expect, test } from 'bun:test';

import type { OutcomeStep } from '../../shared/src/pipeline/decidingSteps.ts';

import {
	createPipelineSessionId,
	isPipelineSessionId,
} from '../../shared/src/pipeline/sessionId.ts';
import {
	deriveSessionOutcome,
	type OutcomeRun,
	type SessionOutcomeInput,
} from '../../shared/src/pipeline/sessionOutcome.ts';
import { parkedRecords } from '../../shared/src/runs/parked-work.ts';

const PARKED =
	'coding parked add-login (live verification blocked); 3 incomplete feature(s) remain; parked_work: add-login was parked, not completed';

function step(sequenceNumber: number, extra: Partial<OutcomeStep> = {}): OutcomeStep {
	return {
		attemptKind: 'ordinary',
		depth: 0,
		displayOrder: sequenceNumber,
		errorMessage: null,
		parentStepResultId: null,
		phase: 'step',
		runId: `run_${sequenceNumber}`,
		sequenceNumber,
		status: 'completed',
		stepDefinitionId: `s${sequenceNumber}`,
		stepName: ['Run coding', 'Review', 'Remediate'][sequenceNumber - 1] ?? 'Step',
		stepType: 'aidd-cli',
		...extra,
	};
}

function run(id: string, extra: Partial<OutcomeRun> = {}): OutcomeRun {
	return { id, status: 'completed', stopReason: 'completed', summary: 'Did it.', ...extra };
}

function outcome(input: Partial<SessionOutcomeInput> = {}) {
	return deriveSessionOutcome({
		errorMessage: null,
		runs: [run('run_1')],
		status: 'completed',
		steps: [step(1), step(2, { runId: null })],
		...input,
	});
}

describe('what a finished session came to', () => {
	test('done counts what finished and what was skipped', () => {
		expect(outcome()).toEqual({ kind: 'done', parkedRecords: [], reason: '2 steps finished.' });
		const skipped = [step(1), step(2, { runId: null, status: 'skipped' })];
		expect(outcome({ steps: skipped })?.reason).toBe('1 step finished, 1 skipped.');
	});

	test('no_work gives the reason the run gave', () => {
		const idle = run('run_1', { stopReason: 'no_work', summary: 'Two are blocked.' });
		const steps = [step(1), step(2, { runId: null, status: 'skipped' })];
		expect(outcome({ runs: [idle], steps })).toEqual({
			kind: 'no_work',
			parkedRecords: [],
			reason: 'Two are blocked.',
		});
		// Another step did something, so the session did too.
		expect(outcome({ runs: [idle, run('run_2')], steps: [step(1), step(2)] })?.kind).toBe(
			'done',
		);
	});

	test('ready_for_review says so in plain words, with no branch or commit', () => {
		expect(outcome({ held: true })).toEqual({
			kind: 'ready_for_review',
			parkedRecords: [],
			reason: 'Built, and kept apart until somebody has looked at it.',
		});
	});

	test("waits_for_decision names the parked record and the run's reason", () => {
		expect(outcome({ runs: [run('run_1', { summary: PARKED })] })).toEqual({
			kind: 'waits_for_decision',
			parkedRecords: ['add-login'],
			reason: 'add-login is parked: live verification blocked.',
		});
	});

	test('waits_for_decision covers a run that stopped for a person', () => {
		const asked = run('run_1', {
			stopReason: 'blocked_needs_user_input',
			summary: 'Which key\nshould it use?',
		});
		expect(outcome({ runs: [asked] })).toMatchObject({
			kind: 'waits_for_decision',
			reason: 'Which key should it use?',
		});
		// Held work beside a question doesn't change the question; a run that asked nothing is named.
		expect(outcome({ held: true, runs: [asked] })?.reason).toBe('Which key should it use?');
		expect(outcome({ runs: [{ ...asked, summary: null }] })?.reason).toBe(
			'Step "Run coding" stopped for a person.',
		);
	});

	test('a parked record that was decided since is no longer waited for', () => {
		const settled = new Set(['add-login']);
		const runs = [run('run_1', { summary: PARKED })];
		expect(outcome({ runs, settled })).toMatchObject({ kind: 'done', parkedRecords: [] });
		expect(outcome({ held: true, runs, settled })?.kind).toBe('ready_for_review');
		expect(outcome({ runs, settled: new Set(['other']) })?.kind).toBe('waits_for_decision');
	});

	test('a step that failed only because it needs an answer waits for it', () => {
		const asked = run('run_2', {
			status: 'failed',
			stopReason: 'blocked_needs_user_input',
			summary: 'Which key should it use?',
		});
		const failed = step(2, { errorMessage: 'needs a person', status: 'failed' });
		const runs = [run('run_1'), asked];
		for (const status of ['failed', 'completed_with_failures'])
			expect(outcome({ runs, status, steps: [step(1), failed] })).toMatchObject({
				kind: 'waits_for_decision',
				reason: 'Which key should it use?',
			});
		// Another step failed by itself, and somebody stopped it: both stay what they are.
		const broke = step(1, { errorMessage: 'exit 2', status: 'failed' });
		expect(outcome({ runs, status: 'failed', steps: [broke, failed] })?.kind).toBe('failed');
		expect(outcome({ runs, status: 'stopped', steps: [failed] })?.kind).toBe('stopped');
	});

	test('a question asked too long ago is no reason to wait, and leaves the other reasons', () => {
		const old = run('run_1', {
			lapsed: true,
			status: 'failed',
			stopReason: 'blocked_needs_user_input',
		});
		const steps = [step(1, { errorMessage: 'needs a person', status: 'failed' })];
		const kind = (extra: Partial<SessionOutcomeInput>) =>
			outcome({ runs: [old], status: 'failed', steps, ...extra })?.kind;
		expect(kind({})).toBe('done');
		expect(kind({ held: true })).toBe('ready_for_review');
		const parked = [old, run('run_2', { summary: PARKED })];
		expect(outcome({ runs: parked, status: 'failed', steps })).toMatchObject({
			kind: 'waits_for_decision',
			reason: 'add-login is parked: live verification blocked.',
		});
		expect(kind({ runs: parked, settled: new Set(['add-login']) })).toBe('done');
	});

	test('a failure names the failed step', () => {
		const failed = step(1, { errorMessage: 'It broke.\nMore.', status: 'failed' });
		expect(outcome({ errorMessage: 'It broke.', status: 'failed', steps: [failed] })).toEqual({
			kind: 'failed',
			parkedRecords: [],
			reason: 'Step "Run coding" failed: It broke.',
		});
		expect(outcome({ errorMessage: 'No recipe', status: 'failed', steps: [] })?.reason).toBe(
			'The session failed: No recipe.',
		);
	});

	test('a partial success starts with the text its error carries', () => {
		const steps = [step(1), step(2, { errorMessage: 'exit 2', status: 'failed' })];
		expect(outcome({ status: 'completed_with_failures', steps })).toMatchObject({
			kind: 'completed_with_failures',
			reason: '1 step failed after earlier steps succeeded: Review: exit 2.',
		});
	});

	test('a retried or auto-fixed step counts as the attempt that decided it', () => {
		const steps = [
			step(1, { displayOrder: 1, errorMessage: 'first try', status: 'failed' }),
			step(1, { attemptKind: 'auto-fix', displayOrder: 2 }),
			step(1, { displayOrder: 3 }),
		];
		expect(outcome({ steps })?.reason).toBe('1 step finished.');
	});

	test('a stop says where, and any failure that was not the stop', () => {
		const stopped = step(2, { status: 'stopped' });
		expect(outcome({ status: 'stopped', steps: [step(1), stopped] })).toMatchObject({
			kind: 'stopped',
			reason: 'Stopped at step "Review".',
		});
		const failed = step(1, { errorMessage: 'exit 2', status: 'failed' });
		expect(outcome({ status: 'stopped', steps: [failed, stopped] })?.reason).toBe(
			'Stopped at step "Review". Step "Run coding" failed: exit 2.',
		);
	});

	test('a session that is still going has none', () => {
		for (const status of ['queued', 'running', 'stopping'])
			expect(outcome({ status })).toBeUndefined();
	});
});

describe('when two outcomes fit', () => {
	const parked = [run('run_1', { summary: PARKED })];

	test('parked and held: a decision comes first, and the sentence names both', () => {
		expect(outcome({ held: true, runs: parked })).toEqual({
			kind: 'waits_for_decision',
			parkedRecords: ['add-login'],
			reason: 'add-login is parked: live verification blocked. The rest is built, and kept apart until somebody has looked at it.',
		});
	});

	test('a stop or a failure comes before the park, whose record is still listed', () => {
		for (const status of ['stopped', 'failed', 'completed_with_failures'] as const) {
			const both = outcome({ held: true, runs: parked, status });
			expect(both?.kind).toBe(status);
			expect(both?.parkedRecords).toEqual(['add-login']);
		}
	});

	test('held work comes before a run that found none', () => {
		const idle = [run('run_1', { stopReason: 'no_work' })];
		expect(outcome({ held: true, runs: idle })?.kind).toBe('ready_for_review');
	});
});

describe('the sentence', () => {
	const secret = `sk-${'a1B2'.repeat(6)}`;

	test('carries no secret, whichever part it came from', () => {
		const failed = step(1, { errorMessage: `bad key ${secret}`, status: 'failed' });
		const asked = run('run_1', { stopReason: 'blocked_needs_user_input', summary: secret });
		const idle = run('run_1', { stopReason: 'no_work', summary: `used ${secret}` });
		const reasons = [
			outcome({ status: 'failed', steps: [failed] }),
			outcome({ runs: [asked] }),
			outcome({ runs: [idle], steps: [step(1)] }),
			outcome({
				runs: [run('run_1', { summary: PARKED.replace('live verification', secret) })],
			}),
		].map((found) => found?.reason ?? '');
		for (const reason of reasons) {
			expect(reason).toContain('[REDACTED]');
			expect(reason).not.toContain(secret.slice(0, 12));
		}
	});

	test('is cut after the secrets are gone, so none is left in half', () => {
		const long = `${'x'.repeat(280)} ${secret}`;
		const failed = step(1, { errorMessage: long, status: 'failed' });
		const reason = outcome({ status: 'failed', steps: [failed] })?.reason ?? '';
		expect(reason).not.toContain('sk-');
		expect(reason.length).toBeLessThan(340);
	});
});

describe('reading a parked record back from a run summary', () => {
	test('knows every shape a run has written', () => {
		const note = 'parked_work: a-b was parked, not completed';
		const cases: [string, string][] = [
			[
				`coding declared a-b parked: waits for 3.2;4 incomplete feature(s) remain; ${note}`,
				'waits for 3.2',
			],
			[
				`coding parked a-b (live verification blocked); none left; ${note}`,
				'live verification blocked',
			],
			[
				`coding parked a-b as waiting_approval (needs a key); none left; ${note}`,
				'needs a key',
			],
			[
				`coding completion marker ignored: no app; feature parked as blocked; 2 incomplete feature(s) remain; ${note}`,
				'no app; feature parked as blocked',
			],
			[note, 'the run gave no reason'],
		];
		for (const [summary, reason] of cases)
			expect(parkedRecords(summary)).toEqual([{ id: 'a-b', reason }]);
	});

	test('reads every record a setup phase parked', () => {
		const summary =
			'onboarding parked on a decision (pick a database); parked_work: one, two awaits approval before the blueprint can continue';
		expect(parkedRecords(summary)).toEqual([
			{ id: 'one', reason: 'pick a database' },
			{ id: 'two', reason: 'pick a database' },
		]);
	});

	test('finds none where nothing was parked', () => {
		for (const summary of [null, undefined, '', 'coding completed one; 2 remain'])
			expect(parkedRecords(summary)).toEqual([]);
	});
});

describe('a session id', () => {
	test('is recognized by its shape', () => {
		expect(isPipelineSessionId(createPipelineSessionId())).toBe(true);
		for (const value of [undefined, 7, '', 'pipe_1', 'run_1_0a1b2c3d', 'pipe_1_0a1b2c3d/..'])
			expect(isPipelineSessionId(value)).toBe(false);
	});
});
