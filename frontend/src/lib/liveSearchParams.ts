/**
 * The query string in the address bar now, as a copy a writer can change and hand to the router.
 *
 * Every writer of URL-backed state starts here, not from a render's `searchParams` and not from the
 * updater form: react-router's updater is handed the `searchParams` of the last render (8.5.4,
 * `useSearchParams`), so two writes that land before React re-renders both start from that copy and
 * the second erases the first. The router updates the address bar before a write returns, so
 * `location.search` already holds the earlier one.
 * @returns A fresh copy, so changing it touches neither the address bar nor another writer's.
 */
export function liveSearchParams(): URLSearchParams {
	return new URLSearchParams(window.location.search);
}

/**
 * Whether the address bar is still on the page an effect belongs to. An effect can run after a
 * navigation has moved the address bar on and before its page unmounts; the live query string is
 * then another page's. A query write would land on that page, and a redirect would undo the
 * navigation.
 * @param pathname The router's pathname at the render the effect came from.
 * @returns False once the address bar shows another path.
 */
export function isLivePath(pathname: string): boolean {
	return new URL(pathname, window.location.origin).pathname === window.location.pathname;
}
