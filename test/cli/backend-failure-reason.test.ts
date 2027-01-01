import { parseCodexBackendLine } from 'aidd-shared/backends/parsers/codex';
import { parseNativeLine } from 'aidd-shared/backends/parsers/native';
import { parsePlainBackendOutput } from 'aidd-shared/backends/parsers/plain';
import { afterAll, describe, expect, test } from 'bun:test';

import type { AgentEvent } from '../../shared/src/backends/types.ts';

import { backendFailureReason as reasonOf } from '../../cli/src/orchestrator/details/event-accumulator.ts';
import { type RunFinalSummary, runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import {
	createOrchestratorTestContext,
	FakeBackend,
	initializeGitProject,
	plan,
	rootDir,
	SequencedBackend,
} from './_helpers/orchestrator-fixture.ts';

// A failed run named no reason although its backend had given one, as Grok's 402.

const PAYMENT = 'API error (status 402 Payment Required)';
const ERROR_EVENT = JSON.stringify({ message: PAYMENT, type: 'error' });

const { cleanup, makeStore } = createOrchestratorTestContext('backend-failure');

afterAll(cleanup);

function backendFailureReason(events: AgentEvent[], exitCode = 72): string | undefined {
	return reasonOf({ events, exitCode });
}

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

	test('is the last one with words, past the retries before it and an error without any', () => {
		const retries = [1, 2].map((n) => ({
			message: `Reconnecting... ${n}/5 (busy)`,
			type: 'error',
		}));
		const failed = { error: { message: PAYMENT }, type: 'turn.failed' };
		const codex = [...retries, failed].flatMap((e) => parseCodexBackendLine(JSON.stringify(e)));
		expect(backendFailureReason(codex)).toBe(PAYMENT);
		expect(backendFailureReason(codex.slice(0, 2))).toBeUndefined();
		const silent: AgentEvent = { fatal: true, reason: 'provider', type: 'error' };
		expect(backendFailureReason([silent, ...codex])).toBe(PAYMENT);
		expect(backendFailureReason([...codex, silent])).toBe(PAYMENT);
		const onlyData = parseCodexBackendLine('{"type":"error","code":7}');
		expect(backendFailureReason([...codex, ...onlyData])).toBe(PAYMENT);
		expect(backendFailureReason(onlyData)).toContain('"code":7');
	});

	test('is nothing when the session ended well or none ran', () => {
		expect(backendFailureReason(backendOutput(ERROR_EVENT), 0)).toBeUndefined();
		expect(reasonOf(undefined)).toBeUndefined();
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
	async function endOf(
		name: string,
		events: AgentEvent[],
		{ args = ['--max-iterations', '1'], then = [] as AgentEvent[][] } = {},
	): Promise<RunFinalSummary | undefined> {
		const store = await makeStore(name);
		await initializeGitProject(store.projectDir);
		let ended: RunFinalSummary | undefined;
		const backend =
			then.length === 0 ? new FakeBackend(events) : new SequencedBackend([events, ...then]);
		await runOrchestrator(plan(store.projectDir, args), {
			backend,
			backendFactory: () => backend,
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

	const roles = ['--secondary-cli', '--overseer-cli', '--exec-cli'];
	const args = ['--triumvirate', ...roles.flatMap((role) => [role, 'native'])];

	test('of several roles names the error that ended its planning', async () => {
		const ended = await endOf('planning', backendOutput(ERROR_EVENT), { args });
		expect(ended).toMatchObject({ errorMessage: PAYMENT, stopReason: 'exit_error' });
	});

	test('of several roles never names the error of an iteration it got over', async () => {
		const transient = backendOutput(JSON.stringify({ message: 'HTTP 500', type: 'error' }));
		const noPlan: AgentEvent[] = [
			{ chunk: 'no plan here\n', type: 'assistant_text' },
			{ exitCode: 0, filesModified: [], type: 'done' },
		];
		const ended = await endOf('later', transient, { args, then: [noPlan] });
		expect(ended?.stopReason).toBe('exit_error');
		expect(ended?.errorMessage).toBeUndefined();
	});
});
