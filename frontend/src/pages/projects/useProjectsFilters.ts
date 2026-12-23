import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router';

import type {
	ProjectAssuranceBucket,
	ProjectDiscoverySkippedRoot,
	ProjectGitStatusMapEntry,
	ProjectPhase,
	ProjectSummary,
} from '../../api/types.ts';

import { filterRegister } from '../../lib/filterFields.ts';
import { isLivePath, liveSearchParams } from '../../lib/liveSearchParams.ts';
import { bucketLabels } from '../../lib/projectPresentation.ts';
import { usePrefsStore } from '../../stores/prefsStore.ts';
import {
	MATURITY_FILTERS,
	type MaturityFilter,
	maturityFilterLabels,
	PHASES,
	PROFILE_BUCKETS,
} from './projects-list-shared.ts';
import { compareProjects, readSortDir, readSortKey, type SortKey } from './projects-list-sort.ts';
import {
	normalizeFilterParams,
	PROJECT_FILTER_KEYS,
	resetFilterParams,
	toggledSortParams,
} from './projectsFilterParams.ts';

function compactRootLabel(path: string, segmentCount = 1): string {
	const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
	const parts = normalized.split('/').filter(Boolean);
	return parts.slice(-segmentCount).join('/') || path;
}

export function useProjectsPageFilters(
	allProjects: ProjectSummary[],
	skippedRoots: ProjectDiscoverySkippedRoot[],
	rootOptionsKnown: boolean,
	gitStatus?: Record<string, ProjectGitStatusMapEntry>,
) {
	const [searchParams, setSearchParams] = useSearchParams();
	const { pathname } = useLocation();
	const projectsFilters = usePrefsStore((state) => state.projectsFilters);
	const setProjectsFilters = usePrefsStore((state) => state.setProjectsFilters);
	const resetProjectsFilters = usePrefsStore((state) => state.resetProjectsFilters);
	const hydratedRef = useRef(false);

	useEffect(() => {
		if (hydratedRef.current || !isLivePath(pathname)) return;
		hydratedRef.current = true;
		const next = liveSearchParams();
		if (PROJECT_FILTER_KEYS.some((key) => next.has(key))) return;
		const saved = PROJECT_FILTER_KEYS.filter((key) => projectsFilters[key]);
		if (saved.length === 0) return;
		for (const key of saved) next.set(key, projectsFilters[key]);
		setSearchParams(next, { replace: true });
	}, [pathname, projectsFilters, setSearchParams]);

	const query = searchParams.get('q') ?? '';
	const rootFilterRaw = searchParams.get('root') ?? 'all';
	const milestoneFilter = searchParams.get('milestone') ?? 'all';
	const profileFilterRaw = searchParams.get('profile') ?? 'all';
	const phaseFilterRaw = searchParams.get('phase') ?? 'all';
	const profileFilter: 'all' | ProjectAssuranceBucket = (PROFILE_BUCKETS as Set<string>).has(
		profileFilterRaw,
	)
		? (profileFilterRaw as ProjectAssuranceBucket)
		: 'all';
	const phaseFilter: 'all' | ProjectPhase = (PHASES as Set<string>).has(phaseFilterRaw)
		? (phaseFilterRaw as ProjectPhase)
		: 'all';
	const maturityFilterRaw = searchParams.get('maturity') ?? 'all';
	const maturityFilter: MaturityFilter = (MATURITY_FILTERS as Set<string>).has(maturityFilterRaw)
		? (maturityFilterRaw as MaturityFilter)
		: 'all';
	const sortKey = readSortKey(searchParams.get('sort'));
	const sortDir = readSortDir(searchParams.get('dir'));

	function updateParam(key: string, value: null | string) {
		const next = liveSearchParams();
		if (value === null || value === '' || value === 'all') next.delete(key);
		else next.set(key, value);
		setSearchParams(next, { replace: true });
	}

	function resetFilters() {
		setSearchParams(resetFilterParams(liveSearchParams()), { replace: true });
		resetProjectsFilters();
	}

	function toggleSort(key: SortKey) {
		setSearchParams(toggledSortParams(liveSearchParams(), key), { replace: true });
	}

	const rootOptions = ((): { label: string; path: string }[] => {
		const roots = new Set<string>();
		for (const project of allProjects) {
			roots.add(project.root);
		}
		for (const root of skippedRoots) {
			roots.add(root.path);
		}
		const duplicateLabels = new Set<string>();
		const seenLabels = new Set<string>();
		for (const root of roots) {
			const label = compactRootLabel(root);
			if (seenLabels.has(label)) duplicateLabels.add(label);
			seenLabels.add(label);
		}
		return [...roots]
			.map((path) => {
				const baseLabel = compactRootLabel(path);
				return {
					label: duplicateLabels.has(baseLabel) ? compactRootLabel(path, 2) : baseLabel,
					path,
				};
			})
			.sort((left, right) => left.label.localeCompare(right.label));
	})();

	// Joined to a string rather than passed as a Set, so the effect below has a dependency that is
	// stable by value. A fresh Set each render would run it each render, and it writes to a store.
	// An empty key can mean either the project list has not loaded or a successful list contains no
	// roots. The query result distinguishes those states so an empty fleet can still reject a stale
	// root without stripping a valid root while its options are still loading.
	const rootPathKey = rootOptions.map((option) => option.path).join('\n');

	// The URL is the filter state and the store is its echo, so this keeps both to the values the
	// surface can actually act on. An unrecognized value used to survive in the address bar while
	// the read path below collapsed it to 'all': the page filtered nothing, hasFilters was false, so
	// the Reset control that would have cleared it reported there was nothing to clear — and the
	// hydration effect above replayed the stored copy onto the next bare /projects visit. Stripping
	// and storing in one pass is what stops the store from ever holding a value the URL is about to
	// lose, which is the state that made it outlive the tab. `searchParams` is what reruns it; what it
	// reads and stores is the live URL, so a write that render has not seen is neither undone nor missed.
	useEffect(() => {
		if (!isLivePath(pathname)) return;
		const rootPaths = rootOptionsKnown
			? new Set(rootPathKey === '' ? [] : rootPathKey.split('\n'))
			: null;
		const live = liveSearchParams();
		const normalized = normalizeFilterParams(live, rootPaths);
		if (normalized) setSearchParams(normalized, { replace: true });
		const stored = normalized ?? live;
		setProjectsFilters({
			dir: stored.get('dir') ?? '',
			maturity: stored.get('maturity') ?? '',
			milestone: stored.get('milestone') ?? '',
			phase: stored.get('phase') ?? '',
			profile: stored.get('profile') ?? '',
			q: stored.get('q') ?? '',
			root: stored.get('root') ?? '',
			sort: stored.get('sort') ?? '',
		});
	}, [
		pathname,
		rootOptionsKnown,
		rootPathKey,
		searchParams,
		setProjectsFilters,
		setSearchParams,
	]);

	const rootFilter =
		rootFilterRaw !== 'all' && rootOptions.some((option) => option.path === rootFilterRaw)
			? rootFilterRaw
			: 'all';

	const milestoneOptions = ((): string[] => {
		const set = new Set<string>();
		for (const project of allProjects) {
			const ms = project.metadata.roadmap?.currentMilestone;
			if (ms) set.add(ms);
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	})();

	const lowerQuery = query.trim().toLowerCase();
	const filtered = allProjects.filter((project) => {
		if (lowerQuery) {
			const haystack = `${project.name} ${project.path}`.toLowerCase();
			if (!haystack.includes(lowerQuery)) return false;
		}
		if (rootFilter !== 'all' && project.root !== rootFilter) return false;
		if (milestoneFilter !== 'all') {
			if ((project.metadata.roadmap?.currentMilestone ?? '') !== milestoneFilter)
				return false;
		}
		if (profileFilter !== 'all' && project.metadata.profile.bucket !== profileFilter) {
			return false;
		}
		if (phaseFilter !== 'all' && project.phase !== phaseFilter) return false;
		if (maturityFilter !== 'all') {
			const maturity = project.metadata.maturity;
			// By state, not percent: an unavailable score is in neither, only under "all".
			if (maturityFilter === 'complete') {
				if (maturity.state !== 'complete') return false;
			} else if (maturityFilter === 'incomplete') {
				if (maturity.state !== 'gap') return false;
			} else if (maturity.currentStageId !== maturityFilter) {
				return false;
			}
		}
		return true;
	});

	const sorted = [...filtered].sort((a, b) => compareProjects(a, b, sortKey, sortDir, gitStatus));

	const hasFilters =
		query.trim().length > 0 ||
		rootFilter !== 'all' ||
		milestoneFilter !== 'all' ||
		profileFilter !== 'all' ||
		phaseFilter !== 'all' ||
		maturityFilter !== 'all';

	// Read from the other end of the same six values `hasFilters` counts: one says whether anything
	// is in force, the other says what, and a seventh filter added above has to reach both.
	const emptyFilters = filterRegister(resetFilters, [
		query.trim() !== '' && { label: 'Search', value: query.trim() },
		profileFilter !== 'all' && { label: 'Profile', value: bucketLabels[profileFilter] },
		phaseFilter !== 'all' && { label: 'Phase', value: phaseFilter },
		maturityFilter !== 'all' && {
			label: 'Maturity',
			value: maturityFilterLabels[maturityFilter],
		},
		rootFilter !== 'all' && {
			label: 'Root',
			value: rootOptions.find((root) => root.path === rootFilter)?.label ?? rootFilter,
		},
		milestoneFilter !== 'all' && { label: 'Milestone', value: milestoneFilter },
	]);

	return {
		emptyFilters,
		hasFilters,
		maturityFilter,
		milestoneFilter,
		milestoneOptions,
		phaseFilter,
		profileFilter,
		query,
		resetFilters,
		rootFilter,
		rootOptions,
		sortDir,
		sorted,
		sortKey,
		toggleSort,
		updateParam,
	};
}
