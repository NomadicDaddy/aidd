import { describe, expect, test } from 'bun:test';

import { type ActivityRunInput, recentActivityEntries } from '../../shared/src/runs/activity.ts';

function run(mode: string, stopReason: string): ActivityRunInput {
	return {
		aiSummary: null,
		backend: null,
		commitsCreated: [],
		commitsCreatedCount: 0,
		completedFeatures: [],
		durationMs: null,
		endedAt: '2026-10-04T12:00:00.000Z',
		executionMode: null,
		exitCode: null,
		filesCreated: 0,
		filesEdited: 0,
		mode,
		model: null,
		phase: null,
		provider: null,
		reasoningEffort: null,
		runId: `run_${mode}_${stopReason}`,
		source: null,
		startedAt: '2026-10-04T11:00:00.000Z',
		stopReason,
		summary: null,
	};
}

function title(mode: string, stopReason: string): string | undefined {
	return recentActivityEntries([run(mode, stopReason)], [])[0]?.title;
}

describe('a run title reads as one sentence', () => {
	test('a blocked run is lowercase mid-sentence, not "Directive run Blocked"', () => {
		expect(title('directive', 'blocked')).toBe('Directive run was blocked');
	});

	test('a run stopped on request reads as stopped in its title and its badge', () => {
		// stop_requested is the stop reason the run control stamps on a run it has stopped, so a
		// timeline entry carrying it has ended: no 'Stop requested' badge under 'was stopped'.
		const [entry] = recentActivityEntries([run('coding', 'stop_requested')], []);
		expect(entry?.title).toBe('Coding run was stopped');
		expect(entry?.statusLabel).toBe('stopped');
		expect(title('coding', 'stopped')).toBe('Coding run was stopped');
	});

	test('a status with no verb of its own is word-split and lowercase', () => {
		expect(title('validate', 'no_work')).toBe('Validate run no work');
		expect(title('validate', 'completed')).toBe('Validate run completed');
	});
});
