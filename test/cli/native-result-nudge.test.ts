import type { AgentClient, AgentLoopRequest } from 'aidd-shared/agent/client';
import type { AgentEvent, PromptInput } from 'aidd-shared/backends/types';
import type { SelectedWork } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import {
	evaluateTextOnlyResponse,
	initialHeuristicState,
} from 'aidd-shared/agent/heuristics/index';
import { runAgentLoop } from 'aidd-shared/agent/loop';
import { disableAiCallLog } from 'aidd-shared/lib/aiCallLog';
import { extractStructuredResult } from 'aidd-shared/orchestrator/result';
import { describe, expect, test } from 'bun:test';

import { promptInputFor } from '../../cli/src/orchestrator/run/backend-stream.ts';

disableAiCallLog();

// native-loop-nudges-a-missing-result-marker: three native directive runs did their work and
// ended in a prose summary with no AIDD_RESULT marker (2026-10-20 twice; keep.md
// run_1797708257196_65f07c23 on 2026-12-19), so each recorded missing_aidd_result and exit 73.

const summary = 'All six points are fixed in four commits, and the gate exits 0. Yahtzee!';
const marker = 'AIDD_RESULT: {"directiveCompleted":true,"summary":"all six points fixed"}';

const directive: PromptInput = {
	cwd: 'D:/applications/demo',
	resultRequired: true,
	text: 'Carry out the directive.',
};

async function collect(stream: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
	const events: AgentEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

function scripted(replies: string[]): { client: AgentClient; requests: AgentLoopRequest[] } {
	const requests: AgentLoopRequest[] = [];
	const client: AgentClient = {
		async complete(request) {
			requests.push(structuredClone(request) as AgentLoopRequest);
			return { text: replies[requests.length - 1] ?? replies.at(-1) ?? '' };
		},
	};
	return { client, requests };
}

describe('a final answer with no result marker (heuristic)', () => {
	test('work that needs a marker is asked once, from the continuation budget', () => {
		const first = evaluateTextOnlyResponse(summary, initialHeuristicState(), {
			resultRequired: true,
		});
		expect(first).toMatchObject({ action: 'nudge', reason: 'missing_result_marker' });
		if (first.action !== 'nudge') throw new Error('expected a nudge');
		expect(first.prompt).toContain('without the AIDD_RESULT marker');
		expect(first.state).toMatchObject({ continuationNudges: 1, resultMarkerNudged: true });
		const second = evaluateTextOnlyResponse(summary, first.state, { resultRequired: true });
		expect(second).toEqual({ action: 'complete' });
	});

	test('work that needs no marker, and planning stages, are not asked', () => {
		expect(evaluateTextOnlyResponse(summary, initialHeuristicState())).toEqual({
			action: 'complete',
		});
		const planning = evaluateTextOnlyResponse(summary, initialHeuristicState(), {
			mode: 'planning',
			resultRequired: true,
		});
		expect(planning).toEqual({ action: 'complete' });
	});

	test('a spent continuation budget completes as before', () => {
		const spent = { ...initialHeuristicState(), continuationNudges: 3 };
		expect(evaluateTextOnlyResponse(summary, spent, { resultRequired: true })).toEqual({
			action: 'complete',
		});
	});

	test('a parseable marker completes at once, and a malformed one keeps its own nudge', () => {
		const options = { resultRequired: true };
		expect(evaluateTextOnlyResponse(marker, initialHeuristicState(), options)).toEqual({
			action: 'complete',
		});
		const malformed = evaluateTextOnlyResponse(
			'Done.\nAIDD_RESULT: { \u2026 }',
			initialHeuristicState(),
			options,
		);
		expect(malformed).toMatchObject({ action: 'nudge', reason: 'malformed_result_marker' });
	});
});

describe('a native directive that ends in prose', () => {
	test('is asked for its marker, re-emits it, and completes with a result', async () => {
		const { client, requests } = scripted([summary, marker]);
		const events = await collect(runAgentLoop(directive, { client }));
		expect(requests).toHaveLength(2);
		expect(requests[1]?.messages?.at(-1)).toMatchObject({
			content: expect.stringContaining('without the AIDD_RESULT marker'),
			role: 'user',
		});
		expect(events).toContainEqual({
			chunk: '[native] missing_result_marker\n',
			stream: 'stdout',
			type: 'raw_log',
		});
		expect(extractStructuredResult(events)).toMatchObject({ directiveCompleted: true });
		expect(events.at(-1)).toEqual({ exitCode: 0, filesModified: [], type: 'done' });
	});

	test('control: without the flag the prose ends the turn with no result', async () => {
		const { client, requests } = scripted([summary, marker]);
		const { resultRequired: _flag, ...unflagged } = directive;
		const events = await collect(runAgentLoop(unflagged, { client }));
		expect(requests).toHaveLength(1);
		expect(extractStructuredResult(events)?.directiveCompleted).toBeUndefined();
	});

	test('asked once only: a second prose answer ends the turn', async () => {
		const { client, requests } = scripted([summary, summary, marker]);
		const events = await collect(runAgentLoop(directive, { client }));
		expect(requests).toHaveLength(2);
		expect(extractStructuredResult(events)?.directiveCompleted).toBeUndefined();
		expect(events.at(-1)).toEqual({ exitCode: 0, filesModified: [], type: 'done' });
	});
});

describe('which work asks the native loop for its marker', () => {
	const generic: SelectedWork = {
		description: 'directive run',
		id: 'directive',
		kind: 'generic',
	};
	const phase: SelectedWork = { description: 'initializer', id: 'phase-init', kind: 'phase' };

	function inputFor(mode: RunPlan['mode'], work: SelectedWork): PromptInput {
		const plan = { mode, projectDir: 'D:/applications/demo' } as RunPlan;
		return promptInputFor(plan, 'prompt', work);
	}

	test('directive work sets resultRequired', () => {
		expect(inputFor('directive', generic).resultRequired).toBe(true);
	});

	test('a directive phase, coding, audit and every other mode leave it unset', () => {
		expect(inputFor('directive', phase).resultRequired).toBeUndefined();
		const modes = ['audit', 'coding', 'interview', 'todo', 'triumvirate', 'validate'] as const;
		for (const mode of modes) expect(inputFor(mode, generic).resultRequired).toBeUndefined();
	});

	// Coding's contract forbids the marker for blocked or unverified work (result-contract.ts), and
	// the outcome check treats its absence there as compliance, so such a turn must not be asked.
	test('a coding turn that ends on a stated blocker is not asked for a marker', async () => {
		const feature: SelectedWork = {
			description: 'feature',
			id: 'people-page',
			kind: 'feature',
		};
		const plan = { mode: 'coding', projectDir: 'D:/applications/demo' } as RunPlan;
		const blocker =
			'STOP-AND-PARK: live verification is blocked, the app does not start. Parked people-page.';
		const { client, requests } = scripted([blocker, marker]);
		const events = await collect(
			runAgentLoop(promptInputFor(plan, 'prompt', feature), { client }),
		);
		expect(requests).toHaveLength(1);
		expect(events.some((event) => event.type === 'raw_log')).toBe(false);
		expect(extractStructuredResult(events)).toBeUndefined();
	});
});
