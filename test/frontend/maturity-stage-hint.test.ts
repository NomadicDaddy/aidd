import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// maturity-stage-hint-matches-its-items: an incomplete stage never reads as all clear (1), "Nothing
// to run" only when every required item is fresh or not applicable (2), and Re-run intake's button
// carries a navigation icon while launching steps keep play (3). The helpers import the overview's
// icons, which resolve only inside the frontend package, so everything runs there.
const FRONTEND = resolve(import.meta.dir, '../../frontend');

const NOTHING_TO_RUN = 'Nothing to run — all required artifacts are complete or marked N/A.';

interface Rendered {
	block: { auditedEarlierStep: string; settled: string };
	hint: Record<string, null | string>;
	icon: Record<string, string>;
	nextButton: Record<'audit' | 'feature' | 'manual', string>;
}

function render(): Rendered {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { MaturityOverview } from './src/pages/projects/detail/MaturityOverview.tsx';
import { MaturityStageBlock } from './src/pages/projects/detail/MaturityStageBlock.tsx';
import { nextActionIconKind, stageHint } from './src/pages/projects/detail/maturityOverviewUtils.ts';

const wrap = (el) => renderToStaticMarkup(h(MemoryRouter, null,
	h(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) }, el)));
const item = (slug, status, required = true) =>
	({ kind: 'fs-file', label: slug, mtime: null, required, slug, status });
const stage = (id, order, status, artifacts) => ({ artifacts, complete: 0, deferred: 0,
	description: id + ' stage', id, label: id[0].toUpperCase() + id.slice(1), notApplicable: 0, order,
	required: artifacts.filter((a) => a.required).length, status });
const mapped = stage('mapped', 3, 'partial', [item('screen-map.md', 'missing')]);
const audits = Array.from({ length: 22 }, (_, i) => item('audit-' + i, 'missing'));
const audited = stage('audited', 6, 'partial', [item('audit-fresh', 'fresh'), ...audits]);
const released = stage('shipped', 7, 'partial', [item('tag', 'missing')]);
const settled = stage('engaged', 5, 'partial', [item('a', 'fresh'), item('b', 'skipped'), item('c', 'missing', false)]);
const deferred = stage('engaged', 5, 'partial', [item('a', 'fresh'), item('b', 'deferred')]);
const block = (s, next) => wrap(h(MaturityStageBlock, { auditProfileLabel: null, disabled: false,
	expanded: true, isAuditStage: false, nextActionStage: next, onRunAudit: () => {}, onToggle: () => {},
	onToggleSkip: () => {}, stage: s }));
const none = { applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0, notApplicable: 0, stale: 0 };
const button = (invocation) => wrap(h(MaturityOverview, { maturity: {
	auditCoverage: none, auditProfileBucket: null, auditProfileLabel: null, coverage: none,
	currentStageId: 'mapped', currentStageLabel: 'Mapped', features: { open: 0, passing: 0, total: 0 },
	nextAction: { invocation, slug: 'x', stageId: 'mapped' }, nextArtifactLabel: null, nextArtifactSlug: null,
	percent: 10, refreshActions: [], stageStatuses: [], stages: [mapped], state: 'gap' },
	projectId: 'p', projectPath: 'D:/x/p',
	release: { deploymentExpected: false, evidence: { reason: 'no-head', status: 'unavailable' } } }));

console.log(JSON.stringify({
	block: { auditedEarlierStep: block(audited, mapped), settled: block(settled, mapped) },
	hint: {
		auditedEarlierStep: stageHint(audited, mapped),
		auditedLaterStep: stageHint(audited, released),
		auditedNoStep: stageHint(audited, undefined),
		complete: stageHint(stage('mapped', 3, 'complete', [item('a', 'fresh')]), undefined),
		deferred: stageHint(deferred, mapped),
		failed: stageHint(stage('engaged', 5, 'partial', [item('a', 'fail')]), mapped),
		holdsStep: stageHint(mapped, mapped),
		settled: stageHint(settled, mapped),
		stale: stageHint(stage('engaged', 5, 'partial', [item('a', 'stale')]), mapped),
	},
	icon: Object.fromEntries(['audit', 'feature', 'manual', 'profile', 'skill']
		.map((invocation) => [invocation, nextActionIconKind({ invocation, slug: 'x', stageId: 'mapped' })])),
	nextButton: { audit: button('audit'), feature: button('feature'), manual: button('manual') },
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

describe('the hint under an expanded maturity stage', () => {
	test('an incomplete stage names the earlier stage that holds the next step', () => {
		// The Audited stage Jimmy found (#104645) in the maturity-rows frames: 22 missing audits,
		// the step in Mapped.
		expect(rendered.hint.auditedEarlierStep).toBe('The next step is in 3. Mapped.');
		expect(rendered.block.auditedEarlierStep).toContain('The next step is in 3. Mapped.');
		expect(rendered.block.auditedEarlierStep).not.toContain('Nothing to run');
	});

	test('a missing, stale or failed required item never reads as all clear', () => {
		expect(rendered.hint.auditedLaterStep).toBeNull();
		expect(rendered.hint.auditedNoStep).toBeNull();
		expect(rendered.hint.stale).toBe('The next step is in 3. Mapped.');
		expect(rendered.hint.failed).toBe('The next step is in 3. Mapped.');
	});

	test('"Nothing to run" needs every required item fresh or not applicable', () => {
		expect(rendered.hint.settled).toBe(NOTHING_TO_RUN);
		expect(rendered.block.settled).toContain(NOTHING_TO_RUN);
		expect(rendered.hint.deferred).toBeNull();
	});

	test('a complete stage, and the stage holding the step, show no hint', () => {
		expect(rendered.hint.complete).toBeNull();
		expect(rendered.hint.holdsStep).toBeNull();
	});
});

describe('the next overall step icon', () => {
	test('Re-run intake navigates, a manual step copies, and launching steps play', () => {
		expect(rendered.icon).toEqual({
			audit: 'play',
			feature: 'navigate',
			manual: 'copy',
			profile: 'play',
			skill: 'play',
		});
	});

	test('the rendered button carries the matching lucide icon', () => {
		expect(rendered.nextButton.feature).toContain('lucide-arrow-right');
		expect(rendered.nextButton.feature).not.toContain('lucide-play');
		expect(rendered.nextButton.audit).toContain('lucide-play');
		expect(rendered.nextButton.manual).toContain('lucide-copy');
	});
});
