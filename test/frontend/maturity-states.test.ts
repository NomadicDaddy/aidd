import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { ProjectSummary } from '../../frontend/src/api/types.ts';
import type { MaturityState } from '../../frontend/src/api/types/maturity.ts';

import {
	coverageFraction,
	maturityRingLabel,
	maturityStateLabel,
} from '../../frontend/src/lib/maturityState.ts';
import { compareProjects } from '../../frontend/src/pages/projects/projects-list-sort.ts';

// maturity-complete-and-unknown-states: a complete ladder, a first gap and an uncomputed score
// read apart on every surface, and an uncomputed score's default 0% is never shown as a reading.
const FRONTEND = resolve(import.meta.dir, '../../frontend');

function render(): Record<string, string> {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { FleetMaturityCard } from './src/pages/dashboard/FleetMaturityCard.tsx';
import { MaturityOverview } from './src/pages/projects/detail/MaturityOverview.tsx';
import { ProjectCard } from './src/pages/projects/ProjectCard.tsx';

const LABELS = ['Specified', 'Structured', 'Mapped', 'Planned', 'Engaged', 'Audited', 'Shipped'];
const statuses = (done) => LABELS.map((label, i) => ({ id: label.toLowerCase(), label,
	status: i < done ? 'complete' : i === done ? 'partial' : 'empty' }));
const badge = (state, done) => ({
	coverage: state === 'unavailable'
		? { applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0, notApplicable: 0, stale: 0 }
		: { applicable: 7, covered: done, deferred: 0, fresh: done, missing: 7 - done, notApplicable: 0, stale: 0 },
	currentStageId: state === 'gap' ? LABELS[done].toLowerCase() : null,
	currentStageLabel: state === 'gap' ? LABELS[done] : null,
	nextArtifactLabel: state === 'gap' ? 'roadmap.json' : null,
	nextArtifactSlug: state === 'gap' ? 'roadmap' : null,
	percent: state === 'complete' ? 100 : state === 'gap' ? Math.round((done / 7) * 100) : 0,
	stageStatuses: state === 'unavailable' ? [] : statuses(done),
	state,
});
const row = (name, state, done) => ({ artifactCounts: null, artifactHealth: 'fresh', featurePassing: 0,
	featureSummary: { audit: 0, completed: 0, feature: 0, pending: 0, remediation: 0, total: 0 },
	featureTotal: 0, hiddenMilestoneCount: 0, id: 'id-' + name, maturity: badge(state, done),
	milestoneCount: 0, milestones: [], name, orphaned: false, path: 'D:/x/' + name, ports: null,
	portStatus: null, priorityBand: 'healthy', priorityScore: 70, routeId: name });
const wrap = (el) => renderToStaticMarkup(h(MemoryRouter, null,
	h(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) }, el)));
const fleet = (projects) => wrap(h(FleetMaturityCard, { isError: false, isLoading: false, onRetry: () => {}, projects }));
const overview = (state) => wrap(h(MaturityOverview, { maturity: { ...badge(state, 7),
	auditCoverage: badge(state, 7).coverage, auditProfileBucket: null, auditProfileLabel: null,
	features: { open: 0, passing: 0, total: 0 }, nextAction: null, refreshActions: [], stages: [] },
	projectId: 'p', projectPath: 'D:/x/p' }));
const card = (state) => wrap(h(ProjectCard, { gitStatus: undefined, portStatus: undefined, project: {
	activeRuns: [], artifactHealth: 'fresh', id: 'p', name: 'proj', path: 'D:/x/proj', phase: 'coding',
	featureStats: { closed: 0, deferred: 0, failing: 0, open: 0, passing: 0, total: 0, waitingApproval: 0 },
	metadata: { addedAt: null, appVersion: null, artifactCheck: null, interview: null,
		maturity: badge(state, 7), ports: null, profile: { bucket: 'single_user_local', source: 'explicit' },
		roadmap: null, screenMapRouteCount: 0, specUpdatedAt: null,
		stack: { family: 'unknown', frameworks: [], label: 'Unknown', languages: [], runtimes: [], source: 'unknown' },
		sync: { lastSyncAt: null, lastSyncError: null, syncState: 'none' }, templateVersion: null,
		testScenariosCount: 0, usage: { totals: { runCount: 0, runsWithReportedCost: 0, runsWithTokenUsage: 0 } } } } }));

console.log(JSON.stringify({
	allUnavailable: fleet([row('u1', 'unavailable', 0), row('u2', 'unavailable', 0)]),
	cardUnavailable: card('unavailable'),
	mixed: fleet([row('zz-done', 'complete', 7), row('aa-none', 'unavailable', 0),
		row('gap-low', 'gap', 1), row('gap-high', 'gap', 5)]),
	overviewComplete: overview('complete'),
	overviewUnavailable: overview('unavailable'),
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, string>;
}

const html = render();
const source = async (rel: string): Promise<string> =>
	await readFile(join(FRONTEND, 'src', rel), 'utf8');

describe('maturity state labels', () => {
	test('one label per state, and a ring label with no percent when no score was computed', () => {
		expect(maturityStateLabel({ currentStageLabel: null, state: 'complete' })).toBe(
			'Checklist complete',
		);
		expect(maturityStateLabel({ currentStageLabel: 'Engaged', state: 'gap' })).toBe(
			'First gap: Engaged',
		);
		expect(maturityStateLabel({ currentStageLabel: null, state: 'unavailable' })).toBe(
			'Unavailable',
		);
		const none = { applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0 };
		const coverage = { ...none, notApplicable: 0, stale: 0 };
		expect(maturityRingLabel('p', { coverage, percent: 0, state: 'unavailable' })).toBe(
			'p evidence coverage unavailable',
		);
		expect(
			maturityRingLabel('p', {
				coverage: { ...coverage, applicable: 7, covered: 3, fresh: 3, missing: 4 },
				percent: 43,
				state: 'gap',
			}),
		).toBe('p evidence coverage 3 of 7 (43%)');
		expect(coverageFraction({ coverage })).toBe('none applicable');
		expect(coverageFraction({ coverage: { ...coverage, applicable: 7, covered: 3 } })).toBe(
			'3/7',
		);
	});
});

describe('fleet maturity card', () => {
	test('a mixed fleet counts states, orders gaps, complete, unavailable, and shows no 0%', () => {
		// Within a state the order is the name: coverage is not a ranking.
		const order = ['gap-high', 'gap-low', 'zz-done', 'aa-none'].map(
			(name) => html.mixed?.indexOf(`>${name}<`) ?? -1,
		);
		expect(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] ?? 0)))).toBe(true);
		expect(html.mixed).toContain('2 with gaps · 1 complete · 1 unavailable');
		expect(html.mixed).not.toContain('% fleet');
		expect(html.mixed).toContain('1/7');
		expect(html.mixed).toContain('aria-label="aa-none evidence coverage unavailable"');
		expect(html.mixed).toContain('Score not computed');
		expect(html.mixed).toContain('Checklist complete');
		expect(html.mixed).toContain('First gap: Structured');
		expect(html.mixed).not.toContain('>0%<');
		expect(html.mixed).not.toContain('evidence coverage 0');
		expect(html.mixed).not.toContain('Not started');
	});

	test('an all-unavailable fleet reads Unavailable with no number', () => {
		expect(html.allUnavailable).toContain('>Unavailable<');
		expect(html.allUnavailable).not.toContain('% fleet');
		expect(html.allUnavailable).not.toContain('>0%<');
		expect(html.allUnavailable).not.toContain('evidence coverage 0');
	});
});

describe('project detail maturity', () => {
	test('complete shows Fully matured; unavailable shows no number, no Fully matured, no complete', () => {
		expect(html.overviewComplete).toContain('Fully matured');
		expect(html.overviewComplete).toContain('Checklist complete');
		expect(html.overviewUnavailable).toContain(
			'aria-label="Project evidence coverage unavailable"',
		);
		expect(html.overviewUnavailable).toContain('Unavailable');
		// The ring's center label and aria value are both numeric for a score; neither renders here.
		expect(html.overviewUnavailable).not.toContain('>0%<');
		expect(html.overviewUnavailable).not.toContain('evidence coverage 0');
		expect(html.overviewUnavailable).not.toContain('Fully matured');
		expect(html.overviewUnavailable).not.toContain('Checklist complete');
		expect(html.overviewUnavailable).not.toContain('All maturity stages complete');
	});
});

describe('projects list', () => {
	const project = (name: string, state: MaturityState, percent: number) =>
		({ metadata: { maturity: { percent, state } }, name }) as unknown as ProjectSummary;

	test('sorting by maturity puts an unavailable score last in both directions', () => {
		const list = [
			project('none', 'unavailable', 0),
			project('low', 'gap', 20),
			project('done', 'complete', 100),
		];
		for (const dir of ['asc', 'desc'] as const) {
			const sorted = [...list].sort((a, b) => compareProjects(a, b, 'maturity', dir));
			expect(sorted.at(-1)?.name).toBe('none');
		}
	});

	test('the filter, the card and the table read the state, not a null stage or the percent', async () => {
		const filters = await source('pages/projects/useProjectsFilters.ts');
		expect(filters).toContain("maturity.state !== 'complete'");
		expect(filters).toContain("maturity.state !== 'gap'");
		for (const file of [
			'pages/projects/ProjectCard.tsx',
			'pages/projects/ProjectTableRow.tsx',
		]) {
			const text = await source(file);
			expect(text).toContain('maturityStateLabel(');
			expect(text).not.toContain("?? 'Complete'");
		}
	});

	test('a project card with no score says Unavailable, with no ring, stage counter or percent', () => {
		expect(html.cardUnavailable).toContain('>Unavailable<');
		expect(html.cardUnavailable).not.toContain('Maturity');
		expect(html.cardUnavailable).not.toContain('Stage ');
		expect(html.cardUnavailable).not.toContain('>0%<');
		expect(html.cardUnavailable).not.toContain('Complete');
	});
});
