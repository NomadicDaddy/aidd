import { describe, expect, test } from 'bun:test';
import { monitorBackend } from 'aidd-shared/backends/monitor';
import { runProcessBackend, shouldDetachProcessBackend } from 'aidd-shared/backends/process';
import type { AgentEvent, CLIBackend, PromptInput } from 'aidd-shared/backends/types';
import { isProcessAlive } from 'aidd-shared/lib/processTree';

import { BackendSafetyEnvelope } from '../../cli/src/orchestrator/backend-safety.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';

// The abort test stops the backend process it started.
allowProcessStops();

class SilentBackend implements CLIBackend {
	readonly name = 'native' as const;
	readonly idleDefaults = { nudgeMs: 5, killMs: 20 };

	async *runPrompt(_input: PromptInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
		await Bun.sleep(50);
		if (signal.aborted) return;
		yield { type: 'done', exitCode: 0, filesModified: [] };
	}
}

class AbortIgnoringBackend implements CLIBackend {
	readonly name = 'native' as const;
	readonly idleDefaults = { nudgeMs: 5, killMs: 10 };

	async *runPrompt(_input: PromptInput, _signal: AbortSignal): AsyncIterable<AgentEvent> {
		await new Promise(() => {});
		yield* [];
	}
}

async function collect(iterable: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
	const events: AgentEvent[] = [];
	for await (const event of iterable) events.push(event);
	return events;
}

function timeout(ms: number): Promise<never> {
	return new Promise((_, reject) =>
		setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms),
	);
}

describe('monitorBackend', () => {
	test('keeps Windows process backends attached to avoid visible orphaned terminals', () => {
		expect(shouldDetachProcessBackend('win32')).toBe(false);
		expect(shouldDetachProcessBackend('linux')).toBe(true);
		expect(shouldDetachProcessBackend('darwin')).toBe(true);
	});

	test('emits idle warning then idle error for silent backend', async () => {
		const events: AgentEvent[] = [];
		for await (const event of monitorBackend(
			new SilentBackend(),
			{ text: 'prompt', cwd: '.' },
			new AbortController().signal,
		)) {
			events.push(event);
		}
		expect(events.some((event) => event.type === 'idle_warning')).toBe(true);
		expect(events.some((event) => event.type === 'error' && event.reason === 'idle')).toBe(
			true,
		);
	});

	test('does not hang when idle backend ignores abort during cleanup', async () => {
		const events = await Promise.race([
			collect(
				monitorBackend(
					new AbortIgnoringBackend(),
					{ text: 'prompt', cwd: '.' },
					new AbortController().signal,
					{ cleanupTimeoutMs: 5 },
				),
			),
			timeout(100),
		]);

		expect(events.some((event) => event.type === 'idle_warning')).toBe(true);
		expect(events.some((event) => event.type === 'error' && event.reason === 'idle')).toBe(
			true,
		);
	});

	test('streams raw_log incrementally without re-emitting the full transcript', async () => {
		// Two writes separated by a delay land in separate stream reads, so a backend that streams
		// incrementally yields one raw_log per chunk. A single late full-transcript dump (the old
		// behavior) would instead yield one combined raw_log and double-log when added to the
		// incremental chunks. Assert both: ≥2 stdout raw_log events and chunks that concatenate to
		// exactly the transcript (no duplication).
		const events = await collect(
			runProcessBackend(
				{
					backend: 'codex',
					command: process.execPath,
					args: [
						'-e',
						"process.stdout.write('aidd-chunk-1\\n'); setTimeout(() => process.stdout.write('aidd-chunk-2\\n'), 60);",
					],
				},
				{ text: 'prompt', cwd: '.' },
				new AbortController().signal,
			),
		);

		const stdoutChunks = events
			.filter((event) => event.type === 'raw_log' && event.stream === 'stdout')
			.map((event) => (event.type === 'raw_log' ? event.chunk : ''));
		expect(stdoutChunks.length).toBeGreaterThanOrEqual(2);
		expect(stdoutChunks.join('')).toBe('aidd-chunk-1\naidd-chunk-2\n');
		expect(events.some((event) => event.type === 'done')).toBe(true);
	});

	test('keeps Claude Code tool-progress heartbeats verbatim in raw_log', async () => {
		const heartbeat = JSON.stringify({
			elapsed_time_seconds: 30,
			heartbeat: true,
			parent_tool_use_id: 'toolu_01P3yUbveYXtHAnFxiMVGGfG',
			tool_name: 'Bash',
			tool_use_id: 'toolu_01P3yUbveYXtHAnFxiMVGGfG-heartbeat-0',
			type: 'tool_progress',
		});
		const events = await collect(
			runProcessBackend(
				{
					args: ['-e', `process.stdout.write(${JSON.stringify(`${heartbeat}\n`)})`],
					backend: 'claude-code',
					command: process.execPath,
				},
				{ cwd: '.', text: 'prompt' },
				new AbortController().signal,
			),
		);
		const rawTranscript = events
			.filter((event) => event.type === 'raw_log' && event.stream === 'stdout')
			.map((event) => (event.type === 'raw_log' ? event.chunk : ''))
			.join('');

		expect(rawTranscript).toBe(`${heartbeat}\n`);
		expect(events.some((event) => event.type === 'tool_call')).toBe(false);
	});

	test('process backend exits promptly on abort', async () => {
		const controller = new AbortController();
		const eventsPromise = collect(
			runProcessBackend(
				{
					backend: 'codex',
					command: process.execPath,
					args: ['-e', 'setInterval(function noop() { return undefined; }, 1000)'],
				},
				{ text: 'prompt', cwd: '.' },
				controller.signal,
			),
		);

		setTimeout(() => controller.abort('test abort'), 20);
		const events = await Promise.race([eventsPromise, timeout(1000)]);

		expect(events.some((event) => event.type === 'error' && event.reason === 'aborted')).toBe(
			true,
		);
		expect(events.some((event) => event.type === 'error' && event.reason === 'provider')).toBe(
			false,
		);

		// The events end before the process does, and only this file may stop a real process, so
		// the next file must not start while the stop is still under way.
		const pids = events.flatMap((event) =>
			event.type === 'started' && event.pid !== undefined ? [event.pid] : [],
		);
		expect(pids).toHaveLength(1);
		const until = Date.now() + 4000;
		while (pids.some(isProcessAlive) && Date.now() < until) await Bun.sleep(10);
		expect(pids.filter(isProcessAlive)).toEqual([]);
	});
});

// An abort that lands before the first event is read used to be lost: the relay was registered
// after the signal had already fired, so the backend ran with a live signal and its success
// was accepted (backend-adapter-events clause 13).
class CountingBackend implements CLIBackend {
	readonly name = 'native' as const;
	readonly idleDefaults = { nudgeMs: 1000, killMs: 2000 };
	invocations = 0;

	async *runPrompt(_input: PromptInput, _signal: AbortSignal): AsyncIterable<AgentEvent> {
		this.invocations += 1;
		yield { exitCode: 0, filesModified: [], type: 'done' };
	}
}

describe('monitorBackend with an abort delivered before consumption', () => {
	test('an operator stop already delivered starts no backend work and keeps its reason', async () => {
		const backend = new CountingBackend();
		const controller = new AbortController();
		controller.abort('operator_stop');
		const events = await collect(
			monitorBackend(backend, { cwd: '.', text: 'prompt' }, controller.signal),
		);
		expect(backend.invocations).toBe(0);
		expect(events).toEqual([{ meta: 'operator_stop', reason: 'aborted', type: 'error' }]);
	});

	test('a safety envelope armed on an expired deadline, before consumption, is honoured', async () => {
		const backend = new CountingBackend();
		const controller = new AbortController();
		// The production order: the monitor is created, the envelope is armed, then consumed.
		const stream = monitorBackend(backend, { cwd: '.', text: 'prompt' }, controller.signal);
		const envelope = new BackendSafetyEnvelope({
			controller,
			runStartedAtMs: Date.now() - 60_000,
			wallClockTimeoutMs: 1_000,
		});
		envelope.arm();
		try {
			const events = await collect(stream);
			expect(envelope.wallClockTimedOut).toBe(true);
			expect(backend.invocations).toBe(0);
			expect(events).toEqual([
				{ meta: 'wall_clock_timeout', reason: 'aborted', type: 'error' },
			]);
		} finally {
			await envelope.teardown();
		}
	});
});
