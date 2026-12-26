import type { AgentEvent } from 'aidd-shared/backends/types';

import { parseCodexBackendLine } from 'aidd-shared/backends/parsers/codex';
import { createGrokBackendParser } from 'aidd-shared/backends/parsers/grok';
import { parseOpencodeFamilyLine } from 'aidd-shared/backends/parsers/opencode-family';
import { describe, expect, test } from 'bun:test';

import type { WindowCommit } from '../../cli/src/orchestrator/run/commit-types.ts';

import { stampEvent } from '../../cli/src/orchestrator/event-clock.ts';
import { attributeCommits } from '../../cli/src/orchestrator/run/commit-attribution.ts';

// The same question asked of what each CLI really prints, through its own parser: how a call and
// its result are paired, and when a call began, differ from one to the next.

const start = Date.UTC(2026, 11, 26, 12);

/** One printed line and the second it arrived. */
type Line = [second: number, line: Record<string, unknown>];

function transcript(parse: (line: string) => AgentEvent[], lines: readonly Line[]): AgentEvent[] {
	return lines.flatMap(([second, line]) => {
		const events = parse(JSON.stringify(line));
		for (const event of events) stampEvent(event, start + second * 1000);
		return events;
	});
}

function commit(letter: string, second: number): WindowCommit {
	return { committedAtMs: start + second * 1000, hash: letter.repeat(40), subject: 'feat: x' };
}

function credits(
	events: readonly AgentEvent[],
	commits: readonly WindowCommit[],
	ownBranch = false,
): string[] {
	const { concurrent, own } = attributeCommits({
		commits,
		endedAtMs: start + 1_000_000,
		events,
		ownBranch,
	});
	return [
		...own.map(({ credit, hash }) => `${hash[0]} ${credit}`),
		...concurrent.map(({ hash }) => `${hash[0]} concurrent`),
	];
}

function codexStart(second: number, id: string, command: string): Line {
	const item = { command, id, status: 'in_progress', type: 'command_execution' };
	return [second, { item, type: 'item.started' }];
}

function codexEnd(second: number, id: string, command: string, output: string): Line {
	const item = {
		aggregated_output: output,
		command,
		exit_code: 0,
		id,
		status: 'completed',
		type: 'command_execution',
	};
	return [second, { item, type: 'item.completed' }];
}

describe('codex', () => {
	test('two commands open at once do not leave a later commit command going', () => {
		const events = transcript(parseCodexBackendLine, [
			codexStart(1, 'item_1', 'ls'),
			codexStart(1, 'item_2', 'cat x'),
			codexEnd(2, 'item_2', 'cat x', 'y'),
			codexEnd(2, 'item_1', 'ls', 'x'),
			codexStart(10, 'item_3', 'git commit -m x'),
			codexEnd(12, 'item_3', 'git commit -m x', '[main aaaaaaa] feat: x'),
		]);
		expect(credits(events, [commit('a', 11), commit('b', 500)])).toEqual([
			'a proven',
			'b concurrent',
		]);
	});

	test('a commit whose output is hidden is inferred, beside another command', () => {
		const events = transcript(parseCodexBackendLine, [
			codexStart(9, 'item_1', 'bun run typecheck'),
			codexStart(10, 'item_2', 'git commit -q -m x'),
			codexEnd(12, 'item_2', 'git commit -q -m x', ''),
			codexEnd(90, 'item_1', 'bun run typecheck', 'ok'),
		]);
		expect(credits(events, [commit('a', 11), commit('b', 60)])).toEqual([
			'a inferred',
			'b concurrent',
		]);
	});
});

describe('grok', () => {
	test('a commit whose output is hidden is inferred', () => {
		const call = { title: 'run_terminal_command', toolName: 'run_terminal_command' };
		const rawInput = { command: 'git commit -q -m x', description: 'Commit' };
		const rawOutput = { exit_code: 0, output: [], output_for_prompt: '', type: 'Bash' };
		const parser = createGrokBackendParser();
		const events = transcript(
			(line) => parser.parseLine(line),
			[
				[10, { ...call, rawInput, toolCallId: 'call-1', type: 'tool_call' }],
				[
					12,
					{
						rawOutput,
						status: 'completed',
						toolCallId: 'call-1',
						type: 'tool_call_update',
					},
				],
			],
		);
		expect(credits(events, [commit('a', 11), commit('b', 60)])).toEqual([
			'a inferred',
			'b concurrent',
		]);
	});
});

describe('opencode and kilo', () => {
	test('a call reported only once it is over began after the event before it', () => {
		const events = transcript(parseOpencodeFamilyLine, [
			[8, { part: { text: 'Committing.', type: 'text' }, type: 'text' }],
			[
				40,
				{
					part: {
						state: { input: { command: 'git commit -q -m x' }, output: '' },
						tool: 'bash',
						type: 'tool',
					},
					type: 'tool_use',
				},
			],
		]);
		expect(credits(events, [commit('a', 11), commit('b', 60), commit('c', 5)])).toEqual([
			'a inferred',
			'b concurrent',
			'c concurrent',
		]);
	});
});

test("a worktree run keeps a silent script's commit, since nobody else commits there", () => {
	const events = transcript(parseCodexBackendLine, [
		codexStart(10, 'item_1', 'bun scripts/commit-all.ts'),
		codexEnd(12, 'item_1', 'bun scripts/commit-all.ts', 'done'),
	]);
	expect(credits(events, [commit('a', 11)])).toEqual(['a concurrent']);
	expect(credits(events, [commit('a', 11)], true)).toEqual(['a inferred']);
});
