import { useSearchParams } from 'react-router';

import type { FeatureSortKey } from './features-list-sort.ts';

import {
	DEFAULT_FEATURE_SORT,
	DEFAULT_FEATURE_SORT_DIR,
	readFeatureSortDir,
	readFeatureSortKey,
} from './features-list-sort.ts';
import {
	FEATURE_FILTER_PARAMS,
	isKnownStatusFilter,
	withUnassignedMilestoneFilter,
} from './featuresUtils.ts';

/**
 * The Features tab's URL-backed view state: the five filter parameters, the ordering, and the
 * writers that change them.
 *
 * Split out of `useFeaturesTab` because this is the one part of that hook that touches nothing but
 * the query string and the page reset, and the tab hook had grown past what one file should hold.
 *
 * Every parameter carries the tab's `feature*` prefix, so a project-detail URL can hold this tab's
 * ordering and the Projects list's bare `sort`/`dir` at the same time without collision.
 *
 * @param resetPage Called before every *filter* write. A filter change can shrink the result set
 *   below the current page, and jumping to a page that no longer exists reads as an empty table.
 *   `toggleSort` deliberately does not call it — see below.
 */
export function useFeatureFilterParams(resetPage: () => void) {
	const [searchParams, setSearchParams] = useSearchParams();
	const sortKey = readFeatureSortKey(searchParams.get('featureSort'));
	const sortDir = readFeatureSortDir(searchParams.get('featureDir'));
	const query = searchParams.get('featureQ') ?? '';
	const rawStatusFilter = searchParams.get('featureStatus') ?? 'all';
	const statusFilter = isKnownStatusFilter(rawStatusFilter) ? rawStatusFilter : 'all';
	const priorityFilter = searchParams.get('featurePriority') ?? 'all';
	const milestoneFilter = searchParams.get('featureMilestone') ?? 'all';
	const sourceFilter = searchParams.get('featureSource') ?? 'all';
	const hasFilters =
		query.trim().length > 0 ||
		statusFilter !== 'all' ||
		priorityFilter !== 'all' ||
		milestoneFilter !== 'all' ||
		sourceFilter !== 'all';

	// Every writer starts from the address bar, not from a copy of the params. react-router's
	// updater form hands the updater the `searchParams` of the last render (react-router 8.5.4,
	// `useSearchParams`), so two writes that land before React re-renders both start from that
	// copy and the second erases the first. At phone width the crawl set Status and then Source
	// inside that window, and one of the two filters vanished from the URL. The router updates the
	// address bar before the write returns, so `location.search` already holds the earlier write.
	function writeParams(update: (live: URLSearchParams) => URLSearchParams): void {
		setSearchParams(update(new URLSearchParams(window.location.search)), { replace: true });
	}

	function updateFilterParam(key: string, value: string): void {
		resetPage();
		writeParams((next) => {
			if (value === '' || value === 'all') next.delete(key);
			else next.set(key, value);
			return next;
		});
	}

	function showUnassigned(): void {
		resetPage();
		writeParams(withUnassignedMilestoneFilter);
	}

	// `FEATURE_FILTER_PARAMS` holds only the filters, so a reset clears what the filter bar shows
	// and leaves the ordering alone — the same call the Projects list makes when it re-applies a
	// non-default sort onto its freshly emptied params.
	function resetFilters(): void {
		resetPage();
		writeParams((next) => {
			for (const key of FEATURE_FILTER_PARAMS) next.delete(key);
			return next;
		});
	}

	/**
	 * Same contract as the Projects table: the active key flips direction, a new key selects itself
	 * ascending. Defaults are absent from the URL rather than spelled out, so the untouched tab
	 * still deep-links as a clean `?tab=features`.
	 *
	 * No `resetPage()`. A filter changes the *size* of the result set and can strand you past its
	 * end; a sort is a permutation — `filteredTotal` is unchanged, page 4 still exists, and snapping
	 * to page 1 would turn "order these differently" into a navigation nobody asked for.
	 */
	function toggleSort(key: FeatureSortKey): void {
		const nextDir = key === sortKey && sortDir === 'asc' ? 'desc' : 'asc';
		writeParams((next) => {
			if (key === DEFAULT_FEATURE_SORT) next.delete('featureSort');
			else next.set('featureSort', key);
			if (nextDir === DEFAULT_FEATURE_SORT_DIR) next.delete('featureDir');
			else next.set('featureDir', nextDir);
			return next;
		});
	}

	return {
		hasFilters,
		milestoneFilter,
		priorityFilter,
		query,
		resetFilters,
		showUnassigned,
		sortDir,
		sortKey,
		sourceFilter,
		statusFilter,
		toggleSort,
		updateFilterParam,
	};
}
