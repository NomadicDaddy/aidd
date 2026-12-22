import { describe, expect, test } from 'bun:test';

import type { AuditDefinition } from '../../frontend/src/api/types.ts';

import {
	type CatalogSort,
	type CatalogSortKey,
	defaultCatalogSort,
	filterAndSortCatalog,
	nextCatalogSort,
} from '../../frontend/src/pages/audits/catalogSort.ts';

interface Measures {
	acceptance: null | number;
	buckets: number;
	cost: null | number;
	missing: number;
	projects: number;
	recurrence: null | number;
	score?: number;
	stale: number;
}

function audit(name: string, measures: Measures, enabled = true): AuditDefinition {
	return {
		applicableBucketCount: measures.buckets,
		applicableProjectCount: measures.projects,
		...(measures.score === undefined ? {} : { changePotential: { score: measures.score } }),
		enabled,
		missingReportCount: measures.missing,
		name,
		outcome: {
			acceptanceRate: { value: measures.acceptance },
			costPerAcceptedFinding: { value: measures.cost },
			recurrenceRate: { value: measures.recurrence },
		},
		path: `audits/${name}.md`,
		staleReportCount: measures.stale,
	} as unknown as AuditDefinition;
}

// No two columns share an order, so a key that read its neighbour's value would fail its row.
const CATALOG = [
	audit('LOGIC', {
		acceptance: 0.5,
		buckets: 3,
		cost: null,
		missing: 0,
		projects: 9,
		recurrence: 0.1,
		score: 21,
		stale: 4,
	}),
	audit('DEVOPS', {
		acceptance: 0.7,
		buckets: 6,
		cost: 1,
		missing: 0,
		projects: 5,
		recurrence: 0.2,
		score: 33,
		stale: 1,
	}),
	audit('AI', {
		acceptance: null,
		buckets: 7,
		cost: 2,
		missing: 3,
		projects: 4,
		recurrence: 0.3,
		score: 0,
		stale: 0,
	}),
	audit(
		'SECURITY',
		{
			acceptance: 0.9,
			buckets: 5,
			cost: 8,
			missing: 1,
			projects: 6,
			recurrence: null,
			stale: 1,
		},
		false,
	),
];

function names(
	sort: CatalogSort,
	filters: { enabledFilter?: 'all' | 'disabled' | 'enabled'; query?: string } = {},
	definitions = CATALOG,
): string[] {
	return filterAndSortCatalog(definitions, {
		enabledFilter: 'all',
		healthFilter: 'all',
		query: '',
		sort,
		...filters,
	}).map((item) => item.name);
}

describe('the audit catalog sorts by the column a reader picks', () => {
	const highestFirst: Record<CatalogSortKey, string[]> = {
		acceptance: ['SECURITY', 'DEVOPS', 'LOGIC', 'AI'],
		buckets: ['AI', 'DEVOPS', 'SECURITY', 'LOGIC'],
		cost: ['SECURITY', 'AI', 'DEVOPS', 'LOGIC'],
		name: ['SECURITY', 'LOGIC', 'DEVOPS', 'AI'],
		projects: ['LOGIC', 'SECURITY', 'DEVOPS', 'AI'],
		recurrence: ['AI', 'DEVOPS', 'LOGIC', 'SECURITY'],
		reports: ['LOGIC', 'AI', 'SECURITY', 'DEVOPS'],
		score: ['DEVOPS', 'LOGIC', 'AI', 'SECURITY'],
	};

	for (const [key, expected] of Object.entries(highestFirst) as [CatalogSortKey, string[]][]) {
		test(`${key}, highest first and then reversed`, () => {
			expect(names({ dir: 'desc', key })).toEqual(expected);
			expect(names({ dir: 'asc', key })).toEqual([...expected].reverse());
		});
	}

	test('an audit with no score sorts below one that scored zero', () => {
		expect(names(defaultCatalogSort)).toEqual(['DEVOPS', 'LOGIC', 'AI', 'SECURITY']);
	});

	test('equal values fall back to the name, A to Z, in both directions', () => {
		const same = { ...CATALOG[0], name: 'BUILD' } as AuditDefinition;
		const tied = [CATALOG[0] as AuditDefinition, same];
		expect(names({ dir: 'desc', key: 'score' }, {}, tied)).toEqual(['BUILD', 'LOGIC']);
		expect(names({ dir: 'asc', key: 'score' }, {}, tied)).toEqual(['BUILD', 'LOGIC']);
	});
});

describe('the audit catalog narrows to what a reader asks for', () => {
	const byName: CatalogSort = { dir: 'asc', key: 'name' };

	test('by enabled state', () => {
		expect(names(byName, { enabledFilter: 'enabled' })).toEqual(['AI', 'DEVOPS', 'LOGIC']);
		expect(names(byName, { enabledFilter: 'disabled' })).toEqual(['SECURITY']);
	});

	test('by a search over the name and the path', () => {
		expect(names(byName, { query: 'sec' })).toEqual(['SECURITY']);
		expect(names(byName, { query: 'audits/logic' })).toEqual(['LOGIC']);
	});
});

describe('picking a column header', () => {
	test('a new column starts high to low, except names, which start A to Z', () => {
		expect(nextCatalogSort(defaultCatalogSort, 'cost')).toEqual({ dir: 'desc', key: 'cost' });
		expect(nextCatalogSort(defaultCatalogSort, 'name')).toEqual({ dir: 'asc', key: 'name' });
	});

	test('the same column again reverses it', () => {
		const reversed = nextCatalogSort(defaultCatalogSort, 'score');
		expect(reversed).toEqual({ dir: 'asc', key: 'score' });
		expect(nextCatalogSort(reversed, 'score')).toEqual(defaultCatalogSort);
	});
});
