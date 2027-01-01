import { parseNativeLine } from 'aidd-shared/backends/parsers/native';
import { parsePlainBackendOutput } from 'aidd-shared/backends/parsers/plain';
import { afterAll, describe, expect, test } from 'bun:test';

import type { AgentEvent } from '../../shared/src/backends/types.ts';

import { backendFailureReason } from '../../cli/src/orchestrator/details/event-accumulator.ts';
import { type RunFinalSummary, runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	createOrchestratorTestContext,
	FakeBackend,
	initializeGitProject,
	plan,
	rootDir,
} from './_helpers/orchestrator-fixture.ts';

// A failed run named no reason although its backend had given one, as Grok's 402.

const PAYMENT = 'API error (status 402 Payment Required)';
const ERROR_EVENT = JSON.stringify({ message: PAYMENT, type: 'error' });

const { cleanup, makeStore } = createOrchestratorTestContext('backend-failure');

afterAll(cleanup);

function backendOutput(stdout: string, stderr = ''): AgentEvent[] {
	return parsePlainBackendOutput(stdout, stderr, 1);
}

describe('the reason a backend gives', () => {
	test('is its own error event, not the exit that follows it', () => {
		expect(backendFailureReason(backendOutput(ERROR_EVENT, 'exit noise'))).toBe(PAYMENT);
	});

	test('is a line its parser knows as an error', () => {
		expect(backendFailureReason(parseNativeLine(`[error] ${PAYMENT}`))).toBe(PAYMENT);
	});

	test('is the fatal error where several were reported', () => {
		const errors: AgentEvent[] = [
			{ meta: { message: 'first' }, reason: 'provider', type: 'error' },
			{ fatal: true, meta: { message: 'last' }, reason: 'provider', type: 'error' },
		];
		expect(backendFailureReason(errors)).toBe('last');
	});

	test.each([
		['a line of the transcript', backendOutput('Error: the tests failed with status 402')],
		['the output of a tool', backendOutput('', 'npm ERR! code 1')],
		['nothing', backendOutput('')],
		[
			'an advisory',
			[
				{ fatal: false, meta: { message: 'shortened' }, reason: 'provider', type: 'error' },
			] satisfies AgentEvent[],
		],
		[
			'an end that aidd brought about',
			[{ meta: 'stop', reason: 'aborted', type: 'error' }] satisfies AgentEvent[],
		],
	])('is never %s', (_name, events) => {
		expect(backendFailureReason(events)).toBeUndefined();
	});
});

describe('a run', () => {
	async function endOf(name: string, events: AgentEvent[]): Promise<RunFinalSummary | undefined> {
		const store = await makeStore(name);
		await initializeGitProject(store.projectDir);
		let ended: RunFinalSummary | undefined;
		await runOrchestrator(plan(store.projectDir, ['--max-iterations', '1']), {
			backend: new FakeBackend(events),
			observer: {
				onFinalSummary: (summary) => {
					ended = summary;
				},
			},
			rootDir,
			runId: `run_${name}`,
			store,
		});
		return ended;
	}

	test('that ends on its backend error names it', async () => {
		const ended = await endOf('payment', backendOutput(ERROR_EVENT));
		expect(ended).toMatchObject({ errorMessage: PAYMENT, stopReason: 'exit_error' });
	});

	test('that ends on an error the backend did not explain names none', async () => {
		const ended = await endOf('unexplained', backendOutput('Error: something in the text'));
		expect(ended?.stopReason).toBe('exit_error');
		expect(ended?.errorMessage).toBeUndefined();
	});
});
