import { describe, expect, test } from 'bun:test';
import type { DirectorChatMessageRecord } from 'aidd-shared';
import type { OpenAICompatibleClientConfig } from 'aidd-shared/agent/client';

import type { ChatAgentToolContext } from '../../backend/src/services/director/chatAgentTools.ts';
import type { FleetSummary, ProfileRow } from '../../backend/src/services/director/types.ts';

import { DirectorChatAgent } from '../../backend/src/services/director/chatAgent.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// A Director Chat turn accepted a provider reply without asking why it stopped, so a reply cut off
// for length or withheld by a content filter was shown as finished and its tool calls ran: a
// truncated `run_cycle` call started a real cycle. A rejected reply now runs none of its tools, and
// actions from earlier turns of the same chat turn are still reported.

type FinishReason = 'content_filter' | 'length' | 'sensitive' | 'stop' | 'tool_calls';

function reply(finish: FinishReason, content: string, cycleCall = false): unknown {
	const toolCalls = cycleCall
		? [{ function: { arguments: '{}', name: 'run_cycle' }, id: 'call_cycle' }]
		: undefined;
	return {
		choices: [
			{
				finish_reason: finish,
				message: { content, ...(toolCalls !== undefined ? { tool_calls: toolCalls } : {}) },
			},
		],
	};
}

function clientWith(responses: unknown[]): () => OpenAICompatibleClientConfig {
	let index = 0;
	return () => ({
		baseUrl: 'https://provider.example/v1',
		fetch: async () => {
			const body = responses[Math.min(index, responses.length - 1)];
			index += 1;
			return new Response(JSON.stringify(body), {
				headers: { 'content-type': 'application/json' },
				status: 200,
			});
		},
		model: 'test-model',
		provider: 'test',
		stream: false,
	});
}

const profile: ProfileRow = {
	backend: 'native',
	createdAt: 0,
	id: 'default',
	instructions: '',
	model: null,
	reasoningEffort: 'low',
	role: 'Fleet Director',
	updatedAt: 0,
};

const message: DirectorChatMessageRecord = {
	actions: [],
	content: 'Run a cycle.',
	createdAt: 0,
	cycleId: null,
	id: 'm1',
	role: 'user',
	sessionId: 's1',
};

function agentFor(responses: unknown[]): { agent: DirectorChatAgent; cycles: () => number } {
	let started = 0;
	const toolContext = {
		startCycle: async () => {
			started += 1;
			return { cycleId: `cycle_${String(started)}` };
		},
	} as unknown as ChatAgentToolContext;
	return {
		agent: new DirectorChatAgent({ resolveClient: clientWith(responses), toolContext }),
		cycles: () => started,
	};
}

async function turn(agent: DirectorChatAgent) {
	return agent.runTurn({
		allowFileEdits: false,
		launcher: TEST_LAUNCHER,
		fleetSummary: { projects: [] } as unknown as FleetSummary,
		messages: [message],
		profile,
		sessionId: 's1',
	});
}

describe('Director Chat refuses an unfinished reply', () => {
	for (const finish of ['length', 'content_filter', 'sensitive'] as const) {
		test(`a ${finish} reply with a run_cycle call fails and starts no cycle`, async () => {
			const { agent, cycles } = agentFor([reply(finish, 'Starting a cycle now', true)]);
			let failure: unknown;
			await turn(agent).catch((error: unknown) => {
				failure = error;
			});
			expect(String(failure)).toContain(finish);
			expect(cycles()).toBe(0);
		});

		test(`a ${finish} reply after a finished action keeps that action and runs nothing new`, async () => {
			const { agent, cycles } = agentFor([
				reply('tool_calls', '', true),
				reply(finish, 'And another', true),
			]);
			const result = await turn(agent);
			expect(cycles()).toBe(1);
			expect(result.actions).toHaveLength(1);
			expect(result.actions[0]?.kind).toBe('run_cycle');
			expect(result.text).toContain('ran into a problem');
		});
	}

	test('a stop reply and a tool_calls reply still work', async () => {
		const { agent, cycles } = agentFor([
			reply('tool_calls', '', true),
			reply('stop', 'Started one cycle.'),
		]);
		const result = await turn(agent);
		expect(cycles()).toBe(1);
		expect(result.text).toBe('Started one cycle.');
		expect(result.actions.map((action) => action.kind)).toEqual(['run_cycle']);
	});
});
