import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { MaturityDetail, ProjectArtifactRecord } from '../../frontend/src/api/types.ts';

import {
	artifactEntryState,
	artifactStateSummary,
} from '../../frontend/src/pages/projects/detail/artifactGroupFilters.ts';

// A maturity row that also has an artifact-check record renders as an ArtifactRow. That branch once
// took only the not-applicable flag, so a deferred row lost its decision, offered Waive again, and
// was filed under missing or healthy by its disk record (Roger, R23 #104770).
const missingSpec: ProjectArtifactRecord = {
	ageDays: null,
	exists: false,
	freshness: 'missing',
	label: 'spec.md',
	mtime: null,
	path: '.aidd/spec.md',
	severity: 'required',
	sizeBytes: 0,
};

const zero = {
	applicable: 0,
	covered: 0,
	deferred: 0,
	fresh: 0,
	missing: 0,
	notApplicable: 0,
	stale: 0,
};

const maturity: MaturityDetail = {
	auditCoverage: zero,
	auditProfileBucket: null,
	auditProfileLabel: null,
	coverage: { ...zero, applicable: 1, deferred: 1 },
	currentStageId: 'specified',
	currentStageLabel: 'Specified',
	features: { open: 0, passing: 0, total: 0 },
	nextAction: null,
	nextArtifactLabel: null,
	nextArtifactSlug: null,
	percent: 0,
	refreshActions: [],
	stageStatuses: [{ id: 'specified', label: 'Specified', status: 'complete' }],
	stages: [
		{
			artifacts: [
				{
					kind: 'catalog',
					label: 'spec.md',
					mtime: null,
					required: true,
					slug: 'spec.md',
					status: 'deferred',
					waiver: { kind: 'deferred', text: 'Spec lands with v2' },
				},
			],
			complete: 0,
			deferred: 1,
			description: 'Specification exists.',
			id: 'specified',
			label: 'Specified',
			notApplicable: 0,
			order: 1,
			required: 1,
			status: 'complete',
		},
	],
	state: 'gap',
};

interface Rendered {
	all: string;
	missingFilter: string;
	restore: unknown[];
	tabNoCheck: string;
	tabNothing: string;
}

function render(): Rendered {
	const script = String.raw`
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactGroups } from './src/pages/projects/detail/ArtifactGroups.tsx';
import { ArtifactRow } from './src/pages/projects/detail/ArtifactRow.tsx';
import { ArtifactsTab } from './src/pages/projects/detail/ArtifactsTab.tsx';
const maturity = ${JSON.stringify(maturity)};
const record = ${JSON.stringify(missingSpec)};
const groups = (filter) => renderToStaticMarkup(h(ArtifactGroups, { disabled: false, filter, maturity,
	onFilterChange: () => {}, onToggleSkip: () => {}, records: [record], skipSet: new Set() }));
const calls = [];
const row = ArtifactRow({ disabled: false, onToggleSkip: (...args) => calls.push(args), record,
	skipped: false, waiver: maturity.stages[0].artifacts[0].waiver });
row.props.onToggleSkip();
// The props ProjectDetailPage passes: metadata.artifactCheck may be null beside maturityDetail.
const tab = (m) => renderToStaticMarkup(h(QueryClientProvider, { client: new QueryClient() },
	h(ArtifactsTab, { artifactCheck: null, artifactHealth: 'missing', maturity: m, projectId: 'p' })));
console.log(JSON.stringify({ all: groups('all'), missingFilter: groups('missing'), restore: calls[0],
	tabNoCheck: tab({ ...maturity, state: 'complete' }), tabNothing: tab(null) }));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Rendered;
}

const rendered = render();
const entry = { artifact: maturity.stages[0]?.artifacts[0], record: missingSpec };

describe('a deferred maturity row with a disk record', () => {
	test('shows its decision and offers Restore, not Waive', () => {
		expect(rendered.all).toContain('Deferred: Spec lands with v2');
		expect(rendered.all).toContain('aria-label="Restore spec.md"');
		expect(rendered.all).not.toContain('aria-label="Waive spec.md"');
		// Its badge matches the lower-case status badge rows without a disk record show.
		expect(rendered.all).toMatch(/<span[^>]*>deferred<\/span>/u);
		expect(rendered.all).not.toMatch(/<span[^>]*>Deferred<\/span>/u);
		// The decision is its own full-width line, before Restore on a phone, not beside the badges.
		expect(rendered.all).toMatch(
			/<p class="[^"]*col-span-3[^"]*max-sm:order-1[^"]*">Deferred: Spec lands with v2<\/p>/u,
		);
	});

	test('Restore clears the waiver under the maturity slug', () => {
		expect(rendered.restore).toEqual(['spec.md', false]);
	});

	test('files as deferred, never as missing, whatever its disk record says', () => {
		if (!entry.artifact) throw new Error('fixture artifact missing');
		const typed = { artifact: entry.artifact, record: entry.record };
		expect(artifactEntryState(typed, new Set())).toBe('deferred');
		expect(artifactStateSummary([typed], new Set())).toMatchObject({
			deferred: 1,
			label: '1 deferred',
			missing: 0,
		});
		expect(rendered.all).toContain('1 deferred');
		expect(rendered.all).not.toContain('1 missing');
		expect(rendered.missingFilter).toContain('No artifacts match this filter.');
	});
});

// A complete project folds its stage rows away on a phone, so the Artifacts tab is where a deferred
// row's decision and Restore stay reachable, and it once returned before listing anything when the
// artifact check snapshot was absent (Roger, R23 #104824).
describe('the Artifacts tab with no artifact check snapshot', () => {
	test('still lists the maturity rows, with the decision and Restore', () => {
		expect(rendered.tabNoCheck).toContain('No artifact check data available.');
		expect(rendered.tabNoCheck).toContain('Deferred: Spec lands with v2');
		expect(rendered.tabNoCheck).toContain('aria-label="Restore spec.md"');
	});

	test('with no maturity either, shows only that there is no check data', () => {
		expect(rendered.tabNothing).toContain('No artifact check data available.');
		expect(rendered.tabNothing).not.toContain('Artifact inventory');
	});
});
