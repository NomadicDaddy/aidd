/**
 * Why the pane has no terminal, when it has none. `no-pty` is the backend answering that this host
 * cannot run one; `needs-token` is the backend answering that the terminal needs the panel web
 * token and none is configured; the other two are the backend not answering, or answering with
 * something else.
 *
 * These were one boolean, set only on a 503. Every other create failure — the web server down, a
 * proxy in the way, a dropped network — raised a toast and left the pane rendering an empty region
 * with no message and no way back, indistinguishable from a terminal that had simply not opened yet.
 */
export type TerminalUnavailableReason = 'error' | 'needs-token' | 'no-pty' | 'unreachable';

/** The backend's code for an operation that needs the web token when none is configured. */
export const OPERATOR_TOKEN_REQUIRED = 'operator-token-required';

/**
 * The reason a failed create maps to. It lives in its own module, with no imports, so the pane's
 * decision can be tested without the API client, sonner, zustand and `window` coming with it.
 *
 * A null status is a request that never reached a responding server, which is the case the boolean
 * could not express: `no-pty` is a host that answered, and telling an operator the PTY backend
 * failed to load when the backend is merely unreachable sends them to the wrong problem. A 401
 * stays `error`: the access-token prompt opens for it, and the pane's retry tries again once the
 * token is entered.
 * @param status The HTTP status, or null when no server answered.
 * @param code The `code` the server's body carried, when it had one.
 * @returns The reason to show.
 */
export function unavailableReasonForStatus(
	status: null | number,
	code?: unknown,
): TerminalUnavailableReason {
	if (status === null) return 'unreachable';
	if (status === 403 && code === OPERATOR_TOKEN_REQUIRED) return 'needs-token';
	return status === 503 ? 'no-pty' : 'error';
}

/** What each reason says on screen. A Record over the union, so a new reason cannot render blank. */
export const terminalUnavailableMessages: Record<TerminalUnavailableReason, string> = {
	error: 'Could not start a terminal session.',
	'needs-token':
		'The terminal needs the panel web token, and none is configured. Set AIDD_WEB_AUTH_TOKEN and restart the panel.',
	'no-pty': 'Terminal is unavailable on this host (PTY backend failed to load).',
	unreachable: 'The terminal service could not be reached.',
};
