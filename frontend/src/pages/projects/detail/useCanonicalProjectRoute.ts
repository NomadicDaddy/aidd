import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { isLivePath } from '../../../lib/liveSearchParams.ts';

export function useCanonicalProjectRoute(
	currentRouteId: string | undefined,
	canonicalRouteId: string | undefined,
): void {
	const { pathname } = useLocation();
	const navigate = useNavigate();
	useEffect(() => {
		if (!canonicalRouteId || !currentRouteId || currentRouteId === canonicalRouteId) return;
		if (!isLivePath(pathname)) return;
		void navigate(
			{
				pathname: `/projects/${encodeURIComponent(canonicalRouteId)}`,
				search: window.location.search,
			},
			{ replace: true },
		);
	}, [canonicalRouteId, currentRouteId, navigate, pathname]);
}
