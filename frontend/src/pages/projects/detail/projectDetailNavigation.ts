import type { SetURLSearchParams } from 'react-router';

import { useEffect } from 'react';
import { useLocation } from 'react-router';

import { isLivePath, liveSearchParams } from '../../../lib/liveSearchParams.ts';

export const PROJECT_DETAIL_TAB_IDS = [
	'artifacts',
	'audits',
	'code',
	'dependencies',
	'diary',
	'features',
	'history',
	'interview',
	'management',
	'milestones',
	'notes',
	'overview',
	'profile',
	'reports',
	'repository',
	'runs',
] as const;

export type DetailTab = (typeof PROJECT_DETAIL_TAB_IDS)[number];

const projectDetailTabIds = new Set<DetailTab>(PROJECT_DETAIL_TAB_IDS);

export function readProjectDetailTab(value: null | string): DetailTab {
	if (value && projectDetailTabIds.has(value as DetailTab)) return value as DetailTab;
	return 'overview';
}

export function projectDetailTabSearchParams(
	current: URLSearchParams,
	tab: DetailTab,
): URLSearchParams {
	const next = new URLSearchParams(current);
	if (tab === 'overview') next.delete('tab');
	else next.set('tab', tab);
	return next;
}

/** The Management tab's Re-run intake card, named by the URL fragment it scrolls itself to. */
export const REINTAKE_CARD_ID = 'reintake';

/**
 * Where a project with no feature records is sent to create them: the Management tab, at the
 * Re-run intake card, with nothing launched.
 * @param current The live search parameters.
 * @returns The search and hash to navigate to.
 */
export function reintakeCardLocation(current: URLSearchParams): { hash: string; search: string } {
	const search = projectDetailTabSearchParams(current, 'management').toString();
	return { hash: `#${REINTAKE_CARD_ID}`, search: `?${search}` };
}

/**
 * Brings a card the URL fragment named into view and moves focus to it. Scrolling alone left a
 * keyboard or screen-reader user on the page body, at the top of the tab order, after the tab they
 * came from unmounted. The card must be focusable (tabIndex -1).
 * @param card The card element, or null before it mounts.
 */
export function revealFragmentTarget(
	card: null | Pick<HTMLElement, 'focus' | 'scrollIntoView'>,
): void {
	if (!card) return;
	card.scrollIntoView({ block: 'start' });
	card.focus({ preventScroll: true });
}

/**
 * The tab named by the URL, with an unrecognized one removed rather than only ignored.
 *
 * readProjectDetailTab already falls back to Overview, so a stale or hand-typed value rendered the
 * right panel — but it stayed in the address bar, so the link an operator copied named a tab the
 * page was not showing. projectDetailTabSearchParams deletes the parameter for Overview rather than
 * writing it, so dropping it is what this surface's own controls would have produced.
 */
export function useProjectDetailTab(
	searchParams: URLSearchParams,
	setSearchParams: SetURLSearchParams,
): DetailTab {
	const { pathname } = useLocation();
	const raw = searchParams.get('tab');
	const tab = readProjectDetailTab(raw);
	useEffect(() => {
		if (raw === null || projectDetailTabIds.has(raw as DetailTab)) return;
		const live = liveSearchParams();
		// A tab picked since this render has already replaced the unrecognized one.
		if (!isLivePath(pathname) || live.get('tab') !== raw) return;
		setSearchParams(projectDetailTabSearchParams(live, 'overview'), { replace: true });
	}, [pathname, raw, setSearchParams]);
	return tab;
}
