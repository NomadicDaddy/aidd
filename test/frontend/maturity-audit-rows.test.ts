import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
	REINTAKE_CARD_ID,
	reintakeCardLocation,
	revealFragmentTarget,
} from '../../frontend/src/pages/projects/detail/projectDetailNavigation.ts';

// maturity-audit-rows-from-own-run: what an audit row says about its own runs (1), refresh work
// at full coverage (2), an earlier stage's action naming its stage (3), and a project with no
// feature records sent to the Re-run intake card without launching anything (4). The overview's
// helpers import its icons, which resolve only inside the frontend package, so they run there.
const FRONTEND = resolve(import.meta.dir, '../../frontend');

interface Rendered {
	actionStage: { current: null | string; earlier: null | string; noCurrent: null | string };
	badge: Record<'completed' | 'neverRun' | 'noCompletion' | 'oneFinding', unknown>;
	completeNoRefresh: string;
	completeWithRefresh: string;
	featureLabel: string;
	reintakeCard: string;
	row: Record<'completed' | 'neverRun' | 'noCompletion', string>;
}

// A <time> element's datetime attribute, whatever case the renderer writes it in.
const time = (iso: string): RegExp => new RegExp(`datetime="${iso.replaceAll('.', '\\.')}"`, 'i');

function render(): Rendered {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { MaturityOverview } from './src/pages/projects/detail/MaturityOverview.tsx';
import { MaturityAuditRow } from './src/pages/projects/detail/MaturityAuditRow.tsx';
import { actionStageLabel, auditCompletionBadge, nextActionLabel } from './src/pages/projects/detail/maturityOverviewUtils.ts';
import { ReintakeCard } from './src/pages/projects/detail/ReintakeCard.tsx';

const wrap = (el) => renderToStaticMarkup(h(MemoryRouter, null,
	h(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) }, el)));
const statuses = ['specified', 'audited'].map((id) => ({ id, label: id, status: 'complete' }));
const refresh = (stageId, slug) => ({ invocation: 'manual', slug, stageId });
const none = { applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0, notApplicable: 0, stale: 0 };
const overview = (refreshActions) => wrap(h(MaturityOverview, { maturity: {
	auditCoverage: none, auditProfileBucket: null, auditProfileLabel: null, coverage: none,
	currentStageId: null, currentStageLabel: null, features: { open: 0, passing: 0, total: 0 }, nextAction: null,
	nextArtifactLabel: null, nextArtifactSlug: null, percent: 100, refreshActions, stageStatuses: statuses, stages: [], state: 'complete' }, projectId: 'p', projectPath: 'D:/x/p' }));
const entry = (overrides) => ({ ageDays: null, auditName: 'SECURITY', changes: null, deferred: false, freshness: 'missing',
	lastCompletion: null, lastReportAt: null, latestReportFileAt: null, skipped: false, staleReasons: [], ...overrides });
// A later unavailable attempt left the newest report file after the newest evidence report.
const completed = entry({ lastCompletion: { findings: 2, finishedAt: '2026-12-10T10:00:00.000Z', runId: 'r1' },
	lastReportAt: '2026-12-09T10:00:00.000Z', latestReportFileAt: '2026-12-12T10:00:00.000Z' });
const row = (e) => wrap(h(MaturityAuditRow, { disabled: false, entry: e, onRun: () => {}, onToggleSkip: () => {} }));
const noCompletion = entry({ latestReportFileAt: '2026-12-01T10:00:00.000Z' });
const neverRun = entry({});
const stages = [{ id: 'specified', label: 'Specified' }, { id: 'audited', label: 'Audited' }];
const action = (stageId) => refresh(stageId, 'project.md');

console.log(JSON.stringify({
	actionStage: {
		current: actionStageLabel(action('audited'), 'audited', stages),
		earlier: actionStageLabel(action('specified'), 'audited', stages),
		noCurrent: actionStageLabel(action('audited'), null, stages),
	},
	badge: {
		completed: auditCompletionBadge(completed),
		neverRun: auditCompletionBadge(neverRun),
		noCompletion: auditCompletionBadge(noCompletion),
		oneFinding: auditCompletionBadge(entry({ lastCompletion: { findings: 1, finishedAt: null, runId: null } })),
	},
	completeNoRefresh: overview([]),
	completeWithRefresh: overview([refresh('specified', 'project.md')]),
	featureLabel: nextActionLabel({ invocation: 'feature', slug: 'feature.json', stageId: 'specified' }),
	reintakeCard: wrap(h(ReintakeCard, { project: { id: 'p', name: 'p', path: 'D:/x/p' } })),
	row: { completed: row(completed), neverRun: row(neverRun), noCompletion: row(noCompletion) },
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Rendered;
}

const rendered = render();

describe('audit row completion labels', () => {
	test('a recorded completion shows its findings, its run and the newest report of any kind', () => {
		expect(rendered.badge.completed).toEqual({
			label: 'completed, 2 findings',
			tone: 'emerald',
		});
		expect(rendered.badge.oneFinding).toMatchObject({ label: 'completed, 1 finding' });
		expect(rendered.row.completed).toContain('completed, 2 findings');
		expect(rendered.row.completed).toMatch(time('2026-12-10T10:00:00.000Z'));
		// The newest report file, even one a later unavailable attempt wrote, not the older
		// report freshness counts as evidence.
		expect(rendered.row.completed).toMatch(time('2026-12-12T10:00:00.000Z'));
		expect(rendered.row.completed).not.toMatch(time('2026-12-09T10:00:00.000Z'));
	});

	test('a report with no recorded completion is never "never run"', () => {
		expect(rendered.badge.noCompletion).toMatchObject({ label: 'no recorded completion' });
		expect(rendered.row.noCompletion).toContain('no recorded completion');
		expect(rendered.row.noCompletion).toMatch(time('2026-12-01T10:00:00.000Z'));
	});

	test('"never run" only when there is neither a completion nor any report', () => {
		expect(rendered.badge.neverRun).toMatchObject({ label: 'never run' });
		expect(rendered.row.neverRun).toContain('never run');
		expect(rendered.row.neverRun).not.toMatch(/datetime=/i);
	});
});

describe('maturity actions', () => {
	test('an action from a stage other than the current one names that stage', () => {
		expect(rendered.actionStage.earlier).toBe('Specified');
		expect(rendered.actionStage.current).toBeNull();
		// At full coverage there is no current stage, so every refresh names its stage.
		expect(rendered.actionStage.noCurrent).toBe('Audited');
	});

	test('a project with no feature records is offered Re-run intake', () => {
		expect(rendered.featureLabel).toBe('Re-run intake');
	});

	test('the Re-run intake step opens the Management tab at its card, keeping other parameters', () => {
		const location = reintakeCardLocation(new URLSearchParams('tab=overview&run=r1'));

		expect(location.hash).toBe(`#${REINTAKE_CARD_ID}`);
		expect(rendered.reintakeCard).toContain(`id="${REINTAKE_CARD_ID}"`);
		expect(new URLSearchParams(location.search).get('tab')).toBe('management');
		expect(new URLSearchParams(location.search).get('run')).toBe('r1');
	});

	test('the Re-run intake card is focusable and takes focus after scrolling into view', () => {
		const calls: string[] = [];
		const card = {
			focus: (options?: FocusOptions) =>
				calls.push(`focus:${String(options?.preventScroll)}`),
			scrollIntoView: () => calls.push('scroll'),
		};

		revealFragmentTarget(card);
		revealFragmentTarget(null);

		// Focus follows the scroll and doesn't scroll again, so the card stays where it landed.
		expect(calls).toEqual(['scroll', 'focus:true']);
		expect(rendered.reintakeCard).toMatch(/<section[^>]*tabindex="-1"/i);
		expect(rendered.reintakeCard).toContain('aria-label="Re-run intake"');
	});

	test('refresh work stays on a complete overview, naming its stage', () => {
		expect(rendered.completeWithRefresh).toContain('Refresh stale items');
		expect(rendered.completeWithRefresh).toContain('(specified)');
		expect(rendered.completeNoRefresh).not.toContain('Refresh stale items');
	});
});
