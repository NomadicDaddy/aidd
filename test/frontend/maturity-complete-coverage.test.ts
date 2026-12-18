import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// A complete checklist is every stage settled, which deferrals and stale evidence also allow. Its
// phone layout hid the coverage counts with the ring, and its badge said "Fully matured" over
// stale or deferred evidence; the Audited stage showed only an applicable total, though its header
// count joins fresh and stale (Roger, R23 #104770, findings 3 and 4).
const FRONTEND = resolve(import.meta.dir, '../../frontend');

interface Rendered {
	auditStage: string;
	completeDeferred: string;
	completeFresh: string;
	completeStale: string;
}

function render(): Rendered {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { MaturityOverview } from './src/pages/projects/detail/MaturityOverview.tsx';
import { MaturityStageBlock } from './src/pages/projects/detail/MaturityStageBlock.tsx';

const wrap = (el) => renderToStaticMarkup(h(MemoryRouter, null,
	h(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { enabled: false } } }) }, el)));
const counts = (o) => ({ applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0, notApplicable: 0, stale: 0, ...o });
const complete = (coverage) => wrap(h(MaturityOverview, { maturity: {
	auditCoverage: counts({}), auditProfileBucket: null, auditProfileLabel: null, coverage, currentStageId: null,
	currentStageLabel: null, features: { open: 0, passing: 1, total: 1 }, nextAction: null, nextArtifactLabel: null,
	nextArtifactSlug: null, percent: Math.round((coverage.covered / coverage.applicable) * 100), refreshActions: [],
	stageStatuses: [{ id: 'specified', label: 'Specified', status: 'complete' }], stages: [], state: 'complete' },
	projectId: 'p', projectPath: 'D:/x/p' }));

console.log(JSON.stringify({
	auditStage: renderToStaticMarkup(h(MaturityStageBlock, {
		auditCoverage: counts({ applicable: 4, covered: 2, deferred: 1, fresh: 1, missing: 1, stale: 1 }),
		auditProfileLabel: 'Single-user local', disabled: false, expanded: true, hasOverallAction: false,
		isAuditStage: true, onRunAudit: () => {}, onToggle: () => {}, onToggleSkip: () => {},
		stage: { artifacts: [], complete: 2, deferred: 1, description: '', id: 'audited', label: 'Audited',
			notApplicable: 0, order: 6, required: 4, status: 'complete' } })),
	completeDeferred: complete(counts({ applicable: 3, covered: 2, deferred: 1, fresh: 2 })),
	completeFresh: complete(counts({ applicable: 3, covered: 3, fresh: 3 })),
	completeStale: complete(counts({ applicable: 3, covered: 3, stale: 3 })),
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

/**
 * The class lists of the elements still open where `marker` starts: its ancestors in the markup.
 * Static markup closes every element and self-closes void SVG children, so a stack is exact here.
 */
function ancestorClasses(html: string, marker: string): string[] {
	const end = html.indexOf(marker);
	if (end < 0) throw new Error(`${marker} not rendered`);
	const stack: string[] = [];
	for (const tag of html.slice(0, end).matchAll(/<(\/?)([a-z][\w-]*)([^>]*?)(\/?)>/gu)) {
		const [, closing, , attributes = '', selfClosing] = tag;
		if (selfClosing || /^(br|hr|img|input|meta|link)$/u.test(tag[2] ?? '')) continue;
		if (closing) stack.pop();
		else stack.push(/class="([^"]*)"/u.exec(attributes)?.[1] ?? '');
	}
	return stack;
}

const rendered = render();
const COUNTS = '<dl aria-label="Evidence coverage"';

describe('a complete checklist', () => {
	test('keeps its coverage counts on phones, where the ring and stage list fold away', () => {
		for (const html of [rendered.completeStale, rendered.completeDeferred]) {
			expect(ancestorClasses(html, COUNTS).some((cls) => cls.includes('max-sm:hidden'))).toBe(
				false,
			);
		}
		expect(rendered.completeStale).toContain('0 fresh · 3 stale · 0 deferred · 0 missing');
		// The control: the ring itself still folds away on a phone.
		expect(
			ancestorClasses(rendered.completeStale, 'role="img"').some((cls) =>
				cls.includes('max-sm:hidden'),
			),
		).toBe(true);
	});

	test('reads Fully matured only when every applicable item is fresh', () => {
		expect(rendered.completeFresh).toContain('Fully matured');
		for (const html of [rendered.completeStale, rendered.completeDeferred]) {
			expect(html).not.toContain('Fully matured');
			expect(html).toContain('Checklist complete');
		}
	});
});

describe('the Audited stage', () => {
	test('splits its audits by freshness beside the applicable total', () => {
		expect(rendered.auditStage).toContain('Profile: Single-user local');
		expect(rendered.auditStage).toContain('1 fresh · 1 stale · 1 deferred · 1 missing');
	});
});
