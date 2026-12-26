import type { AgentEvent } from 'aidd-shared/backends/types';

import { describe, expect, test } from 'bun:test';

import type { WindowCommit } from '../../cli/src/orchestrator/run/commit-types.ts';

import { stampEvent } from '../../cli/src/orchestrator/event-clock.ts';
import { attributeCommits } from '../../cli/src/orchestrator/run/commit-attribution.ts';

// Which commits in a run's window are its own (run-credits-only-its-own-commits). Times are seconds
// after the iteration began; it ends at 1000.

const start = Date.UTC(2026, 11, 26, 12);

function at(second: number, event: AgentEvent): AgentEvent {
	stampEvent(event, start + second * 1000);
	return event;
}

function call(second: number, command: string, callId?: string): AgentEvent {
	const id = callId === undefined ? {} : { callId };
	return at(second, { args: { command }, ...id, tool: 'Bash', type: 'tool_call' });
}

function answer(second: number, result: unknown, callId?: string): AgentEvent {
	const id = callId === undefined ? {} : { callId };
	return at(second, { ...id, result, tool: 'Bash', type: 'tool_result' });
}

const hashOf = (letter: string): string => letter.repeat(40);

function commit(letter: string, second: number): WindowCommit {
	return { committedAtMs: start + second * 1000, hash: hashOf(letter), subject: 'feat: x' };
}

/** What `git commit` prints for that commit. */
function gitLine(letter: string): string {
	return `[main ${letter.repeat(7)}] feat: x\n 1 file changed, 1 insertion(+)`;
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

describe('commit attribution', () => {
	test("credits a commit named in its own command's output", () => {
		const events = [call(10, 'git commit -m x', '1'), answer(12, gitLine('a'), '1')];
		expect(credits(events, [commit('a', 11)])).toEqual(['a proven']);
	});

	test('reads the result as content parts, and a command that runs git elsewhere', () => {
		const events = [
			call(10, 'cd app && git -C "my app" commit -m x', '1'),
			answer(12, [{ text: gitLine('a'), type: 'text' }], '1'),
		];
		expect(credits(events, [commit('a', 11)])).toEqual(['a proven']);
	});

	test('pairs a result without a call id with the only call open', () => {
		const events = [call(10, 'git commit -m x'), answer(12, gitLine('a'))];
		expect(credits(events, [commit('a', 11)])).toEqual(['a proven']);
	});

	test('infers a commit whose line the run read back from a log', () => {
		const events = [
			call(10, 'bun scripts/commit.ts > commit.log', '1'),
			answer(12, '', '1'),
			call(13, 'cat commit.log', '2'),
			answer(14, gitLine('a'), '2'),
		];
		expect(credits(events, [commit('a', 11)])).toEqual(['a inferred']);
	});

	test('infers a commit made while a commit command with no output ran', () => {
		const events = [call(10, 'git commit -q -m x', '1'), answer(12, '', '1')];
		expect(credits(events, [commit('a', 11), commit('b', 60)])).toEqual([
			'a inferred',
			'b concurrent',
		]);
	});

	test('infers a commit that finished after its command had moved to the background', () => {
		const events = [
			call(10, 'git commit -q -m x', '1'),
			answer(12, 'Command running in background with ID: b1', '1'),
		];
		expect(credits(events, [commit('a', 400)])).toEqual(['a inferred']);
	});

	test("leaves a concurrent commit with the run's own subject alone", () => {
		const events = [call(10, 'git commit -m x', '1'), answer(12, gitLine('a'), '1')];
		expect(credits(events, [commit('a', 11), commit('b', 60)])).toEqual([
			'a proven',
			'b concurrent',
		]);
	});

	test('does not credit older commits a fast-forward brought in', () => {
		const events = [call(10, 'git merge --ff-only x', '1'), answer(12, 'Fast-forward', '1')];
		expect(credits(events, [commit('b', -500)])).toEqual(['b concurrent']);
	});

	test('does not take reading the history for making it', () => {
		const events = [
			call(10, 'git log --grep commit', '1'),
			answer(12, `${hashOf('a').slice(0, 7)} feat: x`, '1'),
		];
		expect(credits(events, [commit('a', 11)])).toEqual(['a concurrent']);
	});

	test('credits every commit as unknown when the backend reported no tool call', () => {
		expect(credits([], [commit('a', 11)])).toEqual(['a unknown']);
	});

	test('credits nothing when the backend reported an edit but no command', () => {
		const args = { file_path: 'src/app.ts' };
		const events = [
			at(10, { args, callId: '1', tool: 'Edit', type: 'tool_call' }),
			at(11, { callId: '1', result: 'ok', tool: 'Edit', type: 'tool_result' }),
		];
		expect(credits(events, [commit('a', 12)])).toEqual(['a concurrent']);
	});

	test("does not let another tool's result close an open command", () => {
		const events = [
			call(10, 'git commit -m x'),
			at(11, { result: 'src/app.ts', tool: 'Read', type: 'tool_result' }),
			answer(12, gitLine('a')),
		];
		expect(credits(events, [commit('a', 11)])).toEqual(['a proven']);
	});
});

// Each backend's shell tool under the name, arguments and result its parser passes on, with git's
// line shown and with the commit's output hidden.
describe.each([
	['bash', { command: 'git commit -m x' }, (output: string) => output],
	['Bash', { command: 'git commit -m x' }, (output: string) => [{ text: output, type: 'text' }]],
	['PowerShell', { command: 'git commit -m x' }, (output: string) => output],
	['run_commands', { commands: ['git add .', 'git commit -m x'] }, (output: string) => output],
	[
		'run_terminal_command',
		{ command: 'git commit -m x', description: 'Commit' },
		(output: string) => ({
			exit_code: 0,
			output: [...Buffer.from(output)],
			output_for_prompt: output,
			type: 'Bash',
		}),
	],
])('a commit made with %s', (tool, args, resultOf) => {
	const events = (output: string): AgentEvent[] => [
		at(5, { args: { command: 'git status' }, tool, type: 'tool_call' }),
		at(6, { result: resultOf('nothing to commit'), tool, type: 'tool_result' }),
		at(10, { args, tool, type: 'tool_call' }),
		at(12, { result: resultOf(output), tool, type: 'tool_result' }),
	];

	test("is proven by git's line", () => {
		expect(credits(events(gitLine('a')), [commit('a', 11)])).toEqual(['a proven']);
	});

	test('is inferred when its output is hidden', () => {
		expect(credits(events(''), [commit('a', 11), commit('b', 60)])).toEqual([
			'a inferred',
			'b concurrent',
		]);
	});
});
