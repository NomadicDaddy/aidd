import { useSearchParams } from 'react-router';

import type { SkillCategoryFilter } from '../../lib/catalogCuration.ts';

import { readSkillCategoryFilter } from '../../lib/catalogCuration.ts';
import { catalogFilterSearchParams, readCatalogQuery } from '../../lib/catalogFilterParams.ts';
import { liveSearchParams } from '../../lib/liveSearchParams.ts';

/**
 * The Skills catalog's URL-backed filter state: the two parameters it reads and the three writers
 * that change them.
 *
 * `q` and `category` are derived from the query string — the same contract as the Features tab's
 * `featureQ`/`featureStatus` parameters — so a filtered view can be bookmarked, shared, restored,
 * and traversed with browser history. Selection, dialogs, project targets, and launch state stay
 * local to the page on purpose.
 *
 * Split out of `SkillsPage` for the same reason `useFeatureFilterParams` split out of
 * `useFeaturesTab`: this is the one part of the page that touches nothing but the query string,
 * and the page sits at its line ceiling.
 */
export function useSkillsFilterParams() {
	const [searchParams, setSearchParams] = useSearchParams();
	const query = readCatalogQuery(searchParams);
	const category = readSkillCategoryFilter(searchParams.get('category'));

	// `replace`, not push — a query typed a character at a time is one view evolving, not a history
	// entry per character.
	function writeFilters(updates: Readonly<Record<string, string>>): void {
		setSearchParams(catalogFilterSearchParams(liveSearchParams(), updates), { replace: true });
	}

	function setQuery(value: string): void {
		writeFilters({ q: value });
	}

	function setCategory(value: SkillCategoryFilter): void {
		// `all` is the default, so it is removed rather than written as `category=all`.
		writeFilters({ category: value === 'all' ? '' : value });
	}

	function clearFilters(): void {
		writeFilters({ category: '', q: '' });
	}

	return { category, clearFilters, query, setCategory, setQuery };
}
