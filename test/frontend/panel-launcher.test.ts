import { afterEach, describe, expect, test } from 'bun:test';

import { launchAudits } from '../../frontend/src/api/audits.ts';
import {
	launchSuggestion,
	sendChatMessage,
	triggerDirectorCycle,
} from '../../frontend/src/api/director.ts';
import { runMaturityNext } from '../../frontend/src/api/maturity.ts';
import {
	createProject,
	importProjects,
	retryProjectInitFailure,
	startProjectImplementation,
} from '../../frontend/src/api/projects.ts';
import { launchRecipe } from '../../frontend/src/api/recipes.ts';
import { continueRun, launchDirectiveRun, launchRun } from '../../frontend/src/api/runs.ts';
import { scheduledTaskAction } from '../../frontend/src/api/scheduledTasks.ts';
import { runSkill } from '../../frontend/src/api/skills.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

/** Every request the calls below send, as path and parsed body. */
function captureRequests(): { body: unknown; path: string }[] {
	const sent: { body: unknown; path: string }[] = [];
	globalThis.fetch = (async (input, init) => {
		sent.push({
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
			path: String(input),
		});
		// One answer that carries every field these callers read.
		return new Response(
			JSON.stringify({
				cycle: { cycleId: 'c' },
				messages: {},
				result: {},
				run: {},
				session: {},
			}),
			{ headers: { 'content-type': 'application/json' }, status: 200 },
		);
	}) as typeof fetch;
	return sent;
}

describe('the panel names itself on every launch', () => {
	test('each of the fifteen launch calls sends launcher: panel', async () => {
		const sent = captureRequests();
		const projectDir = 'D:/applications/demo';
		await launchRun({ projectDir });
		await launchDirectiveRun({ executionIntent: 'review-only', projectDir, prompt: 'x' });
		await continueRun('run_1');
		await launchAudits({ projectIds: ['p'] });
		await launchRecipe({ id: 'recipe', projectDir });
		await runSkill({ args: '', executionIntent: 'review-only', projectDir, skillId: 'demo' });
		await scheduledTaskAction('task', 'run');
		await triggerDirectorCycle();
		await sendChatMessage('session', 'hello');
		await launchSuggestion({ id: 'sug' });
		await createProject({ mode: 'fresh', name: 'demo', root: 'D:/applications' });
		await importProjects(['p'], 'register', {});
		await startProjectImplementation('p');
		await retryProjectInitFailure('f');
		await runMaturityNext('p', { slug: 'foundation' });

		expect(sent).toHaveLength(15);
		const unnamed = sent.filter(
			(request) => (request.body as { launcher?: unknown } | undefined)?.launcher !== 'panel',
		);
		expect(unnamed.map((request) => request.path)).toEqual([]);
	});

	test('pausing or resuming a task starts nothing, so it names no launcher', async () => {
		const sent = captureRequests();
		await scheduledTaskAction('task', 'pause');
		await scheduledTaskAction('task', 'resume');
		expect(sent.map((request) => request.body)).toEqual([{}, {}]);
	});
});
