import type { AgentEvent } from 'aidd-shared/backends/types';
import type { BackendName, RunPlan } from 'aidd-shared/plan/types';

import { inProcessBackendNames } from 'aidd-shared/backends/in-process';
import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ActiveRunLog } from '../../cli/src/orchestrator/active-run-log.ts';
import { testTempDir } from '../_helpers/temp.ts';

// ActiveRunLog.open reads only the backend and an optional substitution note.
function planFor(backend: BackendName): RunPlan {
	return { backend } as unknown as RunPlan;
}

async function logOf(backend: BackendName, events: readonly AgentEvent[]): Promise<string> {
	const path = join(await testTempDir('aidd-active-run-log-'), 'run.log');
	const log = await ActiveRunLog.open(planFor(backend), path);
	for (const event of events) log.write(event);
	await log.close();
	return readFile(path, 'utf8');
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

// What NativeBackend emits for one tool call and its closing prose: structured events, no raw_log.
const structuredOnly: AgentEvent[] = [
	{ args: { command: 'bun run check' }, tool: 'bash', type: 'tool_call' },
	{ chunk: 'All checks passed.', type: 'assistant_text' },
];

describe('ActiveRunLog keeps every in-process run transcript', () => {
	test('an lmstudio run that emits only structured events logs their rendered lines', async () => {
		const text = await logOf('lmstudio', structuredOnly);

		expect(text).toContain('$ bun run check');
		expect(text).toContain('All checks passed.');
		// The CLI intro promises a raw stream an in-process backend never sends.
		expect(text).not.toContain('[aidd] lmstudio run started');
	});

	test('every backend that runs through NativeBackend renders the same transcript', async () => {
		for (const backend of inProcessBackendNames) {
			const text = await logOf(backend, structuredOnly);
			expect({ backend, rendered: text.includes('$ bun run check') }).toEqual({
				backend,
				rendered: true,
			});
		}
	});

	test('a CLI backend logs its raw_log stream once and never renders the same events again', async () => {
		const text = await logOf('claude-code', [
			{ chunk: '$ bun run check\n', stream: 'stdout', type: 'raw_log' },
			...structuredOnly,
		]);

		expect(text).toContain('[aidd] claude-code run started');
		expect(count(text, '$ bun run check')).toBe(1);
		expect(text).not.toContain('All checks passed.');
	});
});
