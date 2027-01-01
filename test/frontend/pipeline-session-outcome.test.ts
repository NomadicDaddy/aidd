import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { PipelineSessionRecord } from '../../frontend/src/api/types.ts';

import { sessionBadge, sessionExplanation } from '../../frontend/src/lib/pipelineSessionOutcome.ts';
import { pipelineSessionStepSummary } from '../../frontend/src/pages/pipelineSessions/pipelineSessionSummary.ts';

const FRONTEND = resolve(import.meta.dir, '../../frontend');

type Outcome = NonNullable<PipelineSessionRecord['outcome']>;

function session(
	kind: null | Outcome['kind'],
	reason: string,
	extra: Partial<PipelineSessionRecord> = {},
): PipelineSessionRecord {
	return {
		activeTopLevelStep: null,
		completedAt: 2_000,
		completedTopLevelSteps: 1,
		durationMs: 1_000,
		errorMessage: null,
		executionIdentities: [],
		heldTask: null,
		id: `pipe_${kind}`,
		outcome: kind === null ? null : { kind, parkedRecords: [], reason },
		ownStepFailures: 0,
		parametersJson: '{}',
		parkedWorkRuns: 0,
		projectName: 'aidd',
		projectPath: 'D:/applications/aidd',
		recipeId: 'coding',
		recipeName: 'Coding',
		recipeSha256: null,
		skippedTopLevelSteps: 3,
		startedAt: 1_000,
		status: 'completed',
		stopRequestedAt: null,
		totalSteps: 4,
		...extra,
	};
}

const held = session('ready_for_review', 'Built, and kept apart until somebody has looked at it.', {
	heldTask: { branch: 'aidd/run/1', title: 'Sort the list' },
});
const waits = session('waits_for_decision', 'add-login is parked: no app.', { parkedWorkRuns: 1 });
const failed = session('failed', 'Step "Review" failed: exit 2.', {
	errorMessage: 'exit 2\nIts work was kept on aidd/run-1.',
	status: 'failed',
});
const running = session(null, '', { completedAt: null, status: 'running' });

describe('the words for a session', () => {
	test('follow its outcome', () => {
		const badge = (record: PipelineSessionRecord) => {
			const { label, tone } = sessionBadge(record);
			return [label, tone];
		};
		// Whatever waits for a person is amber.
		expect(badge(held)).toEqual(['Ready for your look', 'amber']);
		// What a stopped or failed session had built waits as well, until it has landed.
		for (const kind of ['stopped', 'failed', 'completed_with_failures'] as const) {
			const status = kind;
			const left = session(kind, 'Why.', {
				heldTask: { branch: 'aidd/run/1', title: null },
				status,
			});
			expect(badge(left)).toEqual(['Stopped halfway', 'amber']);
			expect(badge({ ...left, heldTask: null })[0]).not.toBe('Stopped halfway');
		}
		expect(badge(waits)).toEqual(['Needs your answer', 'amber']);
		expect(badge(session('no_work', 'None.'))).toEqual(['Nothing to build', 'neutral']);
		expect(badge(session('done', '4 steps finished.'))).toEqual(['Done', 'emerald']);
	});

	test('stay what they were for a failure, a stop and a session that still runs', () => {
		const label = (record: PipelineSessionRecord) => sessionBadge(record).label;
		expect(label(failed)).toBe('Failed');
		const partial = { status: 'completed_with_failures' } as const;
		expect(label(session('completed_with_failures', '', partial))).toBe(
			'Completed with failures',
		);
		const stopped = { ownStepFailures: 1, status: 'stopped' } as const;
		expect(label(session('stopped', '', stopped))).toBe('Stopped with failures');
		expect(label(running)).toBe('Running');
	});

	test('head the step count of a session that ended early', () => {
		expect(pipelineSessionStepSummary(waits)).toStartWith('Needs your answer: 1 of 4 steps');
	});
});

describe('the sentence for a session', () => {
	test('marks a failure, and keeps what the error says past its first line', () => {
		expect(sessionExplanation(failed)).toEqual({
			failure: true,
			text: 'Step "Review" failed: exit 2. Its work was kept on aidd/run-1.',
			tone: 'red',
		});
		expect(sessionExplanation(waits)).toMatchObject({ failure: false, tone: 'amber' });
		expect(sessionExplanation(running)).toBeNull();
	});
});

// Out of process, as the other card tests render: there is no DOM here, and `frontend/` is where
// React and the router resolve.
function render(): {
	card: string;
	crowded: string;
	empty: string;
	full: string;
	loading: string;
	unknown: string;
	report: string;
	table: string;
} {
	const script = `
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { RecentSessionsCard } from './src/pages/dashboard/RecentSessionsCard.tsx';
import { SessionSummaryCard } from './src/pages/pipelineSessions/SessionSummaryCard.tsx';
import { UnifiedExecutionTable } from './src/pages/runs/UnifiedExecutionTable.tsx';
const sessions = ${JSON.stringify([held, running, waits, failed])};
const render = (element) => renderToStaticMarkup(
	h(QueryClientProvider, { client: new QueryClient() }, h(MemoryRouter, null, element)));
const card = (list, waiting = [], extra = {}) => render(h(RecentSessionsCard, {
	isError: false, isLoading: false, onRetry: () => {}, sessions: list, waiting,
	waitingFailed: false, ...extra }));
const noop = () => {};
console.log(JSON.stringify({
	card: card(sessions),
	crowded: card(
		[...Array.from({ length: 7 }, (_, at) => ({ ...sessions[3], id: 'pipe_new_' + at })), sessions[2]],
		[sessions[0], sessions[2]]),
	full: card([sessions[3]], Array.from({ length: 6 }, (_, at) => ({ ...sessions[0], id: 'pipe_wait_' + at }))),
	empty: card([sessions[1]]),
	loading: card([sessions[3]], [], { isLoading: true }),
	unknown: card([sessions[3]], [], { waitingFailed: true }),
	report: render(h(SessionSummaryCard, {
		now: 5000, report: { recipeSteps: [], session: sessions[0], stepResults: [] } })),
	table: render(h(UnifiedExecutionTable, {
		continuedRunIds: new Set(), continuePendingId: undefined, description: '', emptyMessage: '',
		entries: sessions.map((session) => ({ kind: 'pipeline', session })),
		expandedSessions: new Set(), icon: null, onContinue: noop, onKill: noop,
		onSelectPipeline: noop, onSelectRun: noop, onSelectStepRun: noop, onStop: noop,
		onStopSession: noop, onToggleSession: noop, projectRouteIdByPath: new Map(),
		selection: undefined, showLifecycleControls: false, title: 'History' })),
}));`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as ReturnType<typeof render>;
}

describe('the pages that show a session', () => {
	const pages = render();

	test('the Runs table shows the outcome and its sentence', () => {
		expect(pages.table).toContain('Ready for your look');
		expect(pages.table).toContain('Built, and kept apart until somebody has looked at it.');
		expect(pages.table).toContain('Needs your answer');
		// "Needs your answer" already says what the parked count would.
		expect(pages.table).not.toContain('1 parked');
		expect(pages.table).toContain('Its work was kept on aidd/run-1.');
	});

	test('the session page shows both, and draws no green bar over work that waits', () => {
		expect(pages.report).toContain('Ready for your look');
		expect(pages.report).toContain('Built, and kept apart until somebody has looked at it.');
		expect(pages.report).not.toContain('emerald');
	});

	test('held work goes by its task, any other session by its recipe', () => {
		for (const page of [pages.table, pages.card]) {
			expect(page).toContain('Look at it: Sort the list (');
			expect(page).toMatch(/title="Sort the list"/u);
			expect(page).toMatch(/title="Coding"/u);
		}
	});

	test('only held work says "Look at it", on the Runs page and the Dashboard', () => {
		for (const page of [pages.table, pages.card]) {
			const links = [...page.matchAll(/aria-label="Look at it: [^"]*"[^>]*href="([^"]*)"/gu)];
			expect(new Set(links.map((link) => link[1]))).toEqual(
				new Set([`/pipeline-sessions/${held.id}`]),
			);
		}
	});

	test('the Dashboard card lists the finished sessions, each with a link', () => {
		for (const { id, outcome } of [held, waits, failed]) {
			expect(pages.card).toContain(`href="/pipeline-sessions/${id}"`);
			expect(pages.card).toContain((outcome?.reason ?? '').replaceAll('"', '&quot;'));
		}
		expect(pages.card).not.toContain('pipe_null');
		expect(pages.empty).toContain('No finished pipeline sessions yet.');
	});

	test('the card says when it does not know what waits, and lists nothing until it has loaded', () => {
		expect(pages.unknown).toContain('Couldn&#x27;t load what waits for you.');
		expect(pages.unknown).toContain('Retry');
		expect(pages.unknown).toContain(failed.id);
		expect(pages.card).not.toContain('load what waits for you');
		expect(pages.loading).toContain('Loading pipeline sessions');
		expect(pages.loading).not.toContain(failed.id);
	});

	test('the card lists all that waits first and once, then fills up to five', () => {
		// The title of each row; one that waits for a look has a second link, "Look at it".
		const order = (html: string) =>
			[...html.matchAll(/title="[^"]*" href="\/pipeline-sessions\/([^"]+)"/gu)].map(
				(match) => match[1],
			);
		expect(order(pages.crowded)).toEqual([
			held.id,
			waits.id,
			'pipe_new_0',
			'pipe_new_1',
			'pipe_new_2',
		]);
		expect(order(pages.full)).toHaveLength(6);
		expect(order(pages.full)).not.toContain(failed.id);
	});
});
