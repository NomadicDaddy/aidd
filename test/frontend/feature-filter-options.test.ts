import { describe, expect, test } from 'bun:test';

import type { ProjectFeature, ProjectRoadmapSummary } from '../../frontend/src/api/types.ts';

import {
	displayValue,
	featureMatchesFilters,
	featurePriorityTone,
	type FeatureVisibilityFilters,
	isKnownStatusFilter,
	listValue,
	milestoneFilterOptions,
	sortedSourceOptions,
	sourceLabelCategory,
	textBlockValue,
	UNASSIGNED_MILESTONE,
} from '../../frontend/src/pages/projects/detail/featuresUtils.ts';

function feature(partial: { id: string } & Partial<ProjectFeature>): ProjectFeature {
	return { status: 'backlog', ...partial };
}

function roadmap(partial: Partial<ProjectRoadmapSummary> = {}): ProjectRoadmapSummary {
	return {
		currentMilestone: null,
		invalidMappings: [],
		milestoneOrder: [],
		milestones: {},
		unmappedFeatureDirectories: [],
		...partial,
	};
}

const allFilters: FeatureVisibilityFilters = {
	milestoneFilter: 'all',
	query: '',
	sourceFilter: 'all',
	statusFilter: 'all',
};

function visible(features: ProjectFeature[], filters: Partial<FeatureVisibilityFilters>): string[] {
	return features
		.filter((each) => featureMatchesFilters(each, { ...allFilters, ...filters }))
		.map((each) => each.id);
}

describe('feature value display', () => {
	test('priority tones match the Dashboard queue', () => {
		expect([0, 1, 2, 3, 9].map(featurePriorityTone)).toEqual([
			'red',
			'red',
			'amber',
			'neutral',
			'neutral',
		]);
	});

	test('displayValue renders each JSON kind, and an absent value as a dash', () => {
		expect([null, undefined, ''].map(displayValue)).toEqual(['—', '—', '—']);
		expect(displayValue(true)).toBe('yes');
		expect(displayValue(false)).toBe('no');
		expect(displayValue(3)).toBe('3');
		expect(displayValue('text')).toBe('text');
		expect(displayValue({ a: 1 })).toBe('{\n  "a": 1\n}');
	});

	test('textBlockValue trims text, joins lists by line, and drops what it cannot show', () => {
		expect(textBlockValue('  spec  ')).toBe('spec');
		expect(textBlockValue(['one', 2, true])).toBe('one\n2\nyes');
		expect(textBlockValue({ a: 1 })).toBe('{\n  "a": 1\n}');
		expect(textBlockValue(7)).toBe('');
		expect(textBlockValue(null)).toBe('');
	});

	test('listValue keeps only the entries that display as something', () => {
		expect(listValue(['a', '', null, 2])).toEqual(['a', '2']);
		expect(listValue('not a list')).toEqual([]);
	});
});

describe('feature visibility filters', () => {
	const features = [
		feature({ category: 'UI', id: 'open', milestone: 'v1.0' }),
		feature({ id: 'done', milestone: 'v1.0', status: 'completed' }),
		feature({ id: 'parked', milestone: 'v2.0', status: 'deferred' }),
		feature({ id: 'passing', passes: true, status: 'in_progress' }),
		feature({ auditSource: 'SECURITY', id: 'audit-finding', milestone: 'v2.0' }),
		feature({ id: 'remediation-fix', milestone: 'v1.0' }),
	];

	test('incomplete hides completed, deferred and passing records', () => {
		expect(visible(features, { statusFilter: 'incomplete' })).toEqual([
			'open',
			'audit-finding',
			'remediation-fix',
		]);
	});

	test('a named status shows only that status', () => {
		expect(visible(features, { statusFilter: 'deferred' })).toEqual(['parked']);
	});

	test('the unassigned milestone filter shows only records with no milestone', () => {
		expect(visible(features, { milestoneFilter: UNASSIGNED_MILESTONE })).toEqual(['passing']);
		expect(visible(features, { milestoneFilter: 'v2.0' })).toEqual(['parked', 'audit-finding']);
	});

	test('source filters match a label exactly, or a whole category through its aggregate', () => {
		expect(visible(features, { sourceFilter: 'Audit: SECURITY' })).toEqual(['audit-finding']);
		expect(visible(features, { sourceFilter: 'Feature: UI' })).toEqual(['open']);
		expect(visible(features, { sourceFilter: '__all_audits' })).toEqual(['audit-finding']);
		expect(visible(features, { sourceFilter: '__all_remediations' })).toEqual([
			'remediation-fix',
		]);
		expect(visible(features, { sourceFilter: '__all_features' })).toEqual([
			'open',
			'done',
			'parked',
			'passing',
		]);
	});

	test('every filter applies together', () => {
		expect(
			visible(features, {
				milestoneFilter: 'v1.0',
				sourceFilter: '__all_features',
				statusFilter: 'incomplete',
			}),
		).toEqual(['open']);
	});

	test('only the listed status filters are known', () => {
		expect(['all', 'incomplete', 'backlog', 'deferred'].every(isKnownStatusFilter)).toBe(true);
		expect(isKnownStatusFilter('archived')).toBe(false);
	});
});

describe('feature filter options', () => {
	test('source labels sort into their categories', () => {
		expect(sourceLabelCategory('Remediation')).toBe('remediation');
		expect(sourceLabelCategory('Audit: SECURITY')).toBe('audit');
		expect(sourceLabelCategory('Feature: UI')).toBe('feature');
		expect(sourceLabelCategory('Feature backlog')).toBe('feature');
	});

	test('an aggregate source option appears only for a category with two or more labels', () => {
		const options = sortedSourceOptions([
			feature({ category: 'UI', id: 'a' }),
			feature({ category: 'API', id: 'b' }),
			feature({ auditSource: 'SECURITY', id: 'c' }),
			feature({ id: 'remediation-d' }),
		]);
		expect(options).toEqual([
			{ label: 'All Features', value: '__all_features' },
			{ label: 'Audit: SECURITY', value: 'Audit: SECURITY' },
			{ label: 'Feature: API', value: 'Feature: API' },
			{ label: 'Feature: UI', value: 'Feature: UI' },
			{ label: 'Remediation', value: 'Remediation' },
		]);
	});

	test('milestone options follow the roadmap, then name invalid ones, then unassigned', () => {
		const options = milestoneFilterOptions(
			[
				feature({ id: 'a', milestone: 'v1.0' }),
				feature({ id: 'b', milestone: 'v9.9' }),
				feature({ id: 'c', milestone: 'v0.1' }),
				feature({ id: 'd' }),
			],
			roadmap({ milestoneOrder: ['v1.0', 'v2.0'] }),
		);
		expect(options).toEqual([
			{ label: 'v1.0', value: 'v1.0' },
			{ label: 'v2.0', value: 'v2.0' },
			{ label: 'Invalid: v0.1', value: 'v0.1' },
			{ label: 'Invalid: v9.9', value: 'v9.9' },
			{ label: 'Unassigned', value: UNASSIGNED_MILESTONE },
		]);
	});

	test('an unmapped directory on the roadmap alone still offers the unassigned option', () => {
		const options = milestoneFilterOptions(
			[feature({ id: 'a', milestone: 'v1.0' })],
			roadmap({ milestoneOrder: ['v1.0'], unmappedFeatureDirectories: ['ghost'] }),
		);
		expect(options.map((option) => option.value)).toEqual(['v1.0', UNASSIGNED_MILESTONE]);
	});

	test('with no roadmap, every milestone a record names is invalid', () => {
		expect(milestoneFilterOptions([feature({ id: 'a', milestone: 'v1.0' })], null)).toEqual([
			{ label: 'Invalid: v1.0', value: 'v1.0' },
		]);
	});
});
