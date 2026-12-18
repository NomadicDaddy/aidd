import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// maturity-evidence-coverage-breakdown: the gauge says what it counts, with its numerator and
// denominator (1), the evidence and audit states behind it (2), delivery beside it (3), and each
// waived row its reason or decision (4). The components import their icons, which resolve only
// inside the frontend package, so they render there.
const FRONTEND = resolve(import.meta.dir, '../../frontend');

interface Rendered {
	artifactNa: string;
	auditDeferred: string;
	auditOpen: string;
	overviewGap: string;
	overviewNone: string;
	stageCount: Record<'mixed' | 'none' | 'plain', string>;
	waiver: Record<'deferredNoText' | 'naNoText', string>;
}

function render(): Rendered {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { MaturityArtifactRow } from './src/pages/projects/detail/MaturityArtifactRow.tsx';
import { MaturityAuditRow } from './src/pages/projects/detail/MaturityAuditRow.tsx';
import { MaturityOverview } from './src/pages/projects/detail/MaturityOverview.tsx';
import { stageCountLabel, waiverText } from './src/pages/projects/detail/maturityOverviewUtils.ts';

const wrap = (el) => renderToStaticMarkup(h(MemoryRouter, null,
	h(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) }, el)));
const counts = (o) => ({ applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0, notApplicable: 0, stale: 0, ...o });
const overview = (state, coverage, auditCoverage, features) => wrap(h(MaturityOverview, { maturity: {
	auditCoverage, auditProfileBucket: null, auditProfileLabel: null, coverage, currentStageId: null,
	currentStageLabel: null, features, nextAction: null, nextArtifactLabel: null, nextArtifactSlug: null,
	percent: coverage.applicable === 0 ? 100 : Math.round((coverage.covered / coverage.applicable) * 100),
	refreshActions: [], stageStatuses: [{ id: 'specified', label: 'Specified', status: 'complete' }], stages: [],
	state }, projectId: 'p', projectPath: 'D:/x/p' }));
const entry = (o) => ({ ageDays: null, auditName: 'TESTING', changes: null, deferred: false, freshness: 'missing',
	lastCompletion: null, lastReportAt: null, latestReportFileAt: null, skipped: false, staleReasons: [], ...o });
const auditRow = (e, waiver) => wrap(h(MaturityAuditRow, { disabled: false, entry: e, onRun: () => {},
	onToggleSkip: () => {}, waiver }));
const stage = (o) => ({ artifacts: [], complete: 2, deferred: 0, description: '', id: 'mapped', label: 'Mapped',
	notApplicable: 0, order: 3, required: 3, status: 'partial', ...o });

console.log(JSON.stringify({
	artifactNa: wrap(h(MaturityArtifactRow, { artifact: { kind: 'catalog', label: 'screen-map.md', mtime: null,
		required: true, slug: 'screen-map.md', status: 'skipped', waiver: { kind: 'not_applicable', text: 'No UI' } },
		disabled: false, onToggleSkip: () => {} })),
	auditDeferred: auditRow(entry({ deferred: true }), { kind: 'deferred', text: 'After the fixtures land' }),
	auditOpen: auditRow(entry({}), undefined),
	overviewGap: overview('gap',
		counts({ applicable: 10, covered: 7, deferred: 1, fresh: 5, missing: 2, notApplicable: 1, stale: 2 }),
		counts({ applicable: 3, covered: 1, deferred: 1, fresh: 1, missing: 1 }),
		{ open: 4, passing: 6, total: 10 }),
	overviewNone: overview('complete', counts({ notApplicable: 2 }), counts({}), { open: 0, passing: 0, total: 0 }),
	stageCount: {
		mixed: stageCountLabel(stage({ deferred: 1, notApplicable: 1 })),
		none: stageCountLabel(stage({ complete: 0, notApplicable: 2, required: 0 })),
		plain: stageCountLabel(stage({})),
	},
	waiver: {
		deferredNoText: waiverText({ kind: 'deferred', text: null }),
		naNoText: waiverText({ kind: 'not_applicable', text: null }),
	},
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

describe('the coverage gauge', () => {
	test('is labelled Evidence coverage and shows covered of applicable', () => {
		expect(rendered.overviewGap).toContain('Evidence coverage');
		expect(rendered.overviewGap).toContain('7/10');
		expect(rendered.overviewGap).toContain(
			'aria-label="Project evidence coverage 7 of 10 (70%)"',
		);
		expect(rendered.overviewGap).toContain('>Coverage<');
		expect(rendered.overviewGap).not.toContain('>Maturity<');
	});

	test('names fresh, stale, deferred and missing evidence, and the audits apart', () => {
		expect(rendered.overviewGap).toContain(
			'5 fresh · 2 stale · 1 deferred · 2 missing · 1 N/A',
		);
		expect(rendered.overviewGap).toContain('1 fresh · 0 stale · 1 deferred · 1 missing');
	});

	test('shows passing and open features beside coverage, labelled Open', () => {
		expect(rendered.overviewGap).toContain('6/10 passing · 4 open');
	});

	test('a project with nothing applicable reads "none applicable", not 0/0', () => {
		expect(rendered.overviewNone).toContain('none applicable');
		expect(rendered.overviewNone).not.toContain('0/0');
		// Nothing applies, so nothing is fresh to claim: the checklist is done, not "fully matured".
		expect(rendered.overviewNone).not.toContain('Fully matured');
		expect(rendered.overviewNone).toContain('Checklist complete');
	});
});

describe('stage counts', () => {
	test('a stage names its deferred and not-applicable rows beside covered of applicable', () => {
		expect(rendered.stageCount.plain).toBe('2/3');
		expect(rendered.stageCount.mixed).toBe('2/3 · 1 deferred · 1 N/A');
		expect(rendered.stageCount.none).toBe('none applicable');
	});
});

describe('waived rows', () => {
	test('a not-applicable artifact shows its reason and offers Restore', () => {
		expect(rendered.artifactNa).toContain('Not applicable: No UI');
		expect(rendered.artifactNa).toContain('Restore');
	});

	test('a deferred audit shows its decision, keeps its Run button, and offers Restore', () => {
		expect(rendered.auditDeferred).toContain('Deferred: After the fixtures land');
		expect(rendered.auditDeferred).toContain('>deferred<');
		expect(rendered.auditDeferred).toContain('Run');
		expect(rendered.auditDeferred).toContain('Restore');
		expect(rendered.auditDeferred).not.toContain('Waive');
	});

	test('an unwaived audit offers Waive, which asks for a reason or decision', () => {
		expect(rendered.auditOpen).toContain('Waive…');
		expect(rendered.auditOpen).not.toContain('Restore');
		expect(rendered.auditOpen).not.toContain('Mark N/A');
	});

	test('a waiver written before reasons existed says none was recorded', () => {
		expect(rendered.waiver.naNoText).toBe('Not applicable: no reason recorded');
		expect(rendered.waiver.deferredNoText).toBe('Deferred: no decision recorded');
	});
});
