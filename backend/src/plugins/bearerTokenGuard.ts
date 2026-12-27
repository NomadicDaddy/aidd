import type { ResolvedWebConfig } from 'aidd-shared/config';

import { isLoopbackHostname } from 'aidd-shared';
import { Elysia } from 'elysia';
import { timingSafeEqual } from 'node:crypto';

/**
 * Inbound bearer-token guard.
 *
 * Always mounted (see server.ts wiring). It gates `/api/*` (which includes both
 * WebSocket upgrades). A direct same-machine caller — the local browser UI, local
 * MCP/bridge — connects over loopback with no forwarding headers and is allowed without
 * a token; every other caller must present `Authorization: Bearer <token>`.
 *
 * Crucially, the loopback exemption is voided for FORWARDED requests (those carrying
 * `X-Forwarded-*` / `Forwarded` / `X-Real-IP`). Behind a reverse proxy (e.g. Caddy) the
 * transport peer is always the proxy on loopback, so a naive loopback exemption would
 * trust the entire network the proxy fronts. A forwarded request must therefore present
 * a valid token, and if no token is configured it is denied — you cannot safely expose
 * an unauthenticated control plane through a proxy. To serve the UI through a proxy, set
 * `web.authToken` (the browser UI and clients attach it automatically).
 *
 * The loopback exemption also requires a trusted `Host` hostname. A DNS-rebinding page is served
 * from the attacker's own name re-pointed at 127.0.0.1, so its requests arrive from a loopback
 * peer with no forwarding headers; only the foreign `Host` gives it away. An untrusted host must
 * present the configured token, and with no token configured it is denied.
 *
 * A panel with no token configured at all is the default local setup and stays open to
 * direct callers — but only while it is loopback-bound. With `web.allowRemote` set and no
 * token, the same panel would answer the network unauthenticated, so it is held to loopback
 * peers instead. `assertWebAuthTokenPresent` (startHelpers.ts) stops that configuration from
 * binding in the first place; this is the second line, for a config that arrives some other way.
 *
 * Query-string tokens (`?token=`) are accepted ONLY for the two WebSocket upgrades, `/api/v1/ws`
 * and `/api/v1/terminal/ws`, where browsers cannot set request headers on the handshake. Every other
 * `/api/` request must use the `Authorization` header: query-string tokens leak more
 * readily through browser history, proxies, and access logs.
 */

/** True for `127.0.0.0/8`, `::1`, and IPv4-mapped loopback (`::ffff:127.0.0.1`). */
export function isLoopbackAddress(address: string): boolean {
	return isLoopbackHostname(address.replace(/^::ffff:/i, ''));
}

function tokensMatch(provided: null | string | undefined, expected: string): boolean {
	if (!provided) return false;
	const providedBytes = Buffer.from(provided);
	const expectedBytes = Buffer.from(expected);
	if (providedBytes.length !== expectedBytes.length) return false;
	return timingSafeEqual(providedBytes, expectedBytes);
}

/** The only `/api/` paths allowed to authenticate via a `?token=` query string (WS upgrades). */
const WS_UPGRADE_PATHS = new Set(['/api/v1/terminal/ws', '/api/v1/ws']);

/**
 * Headers a reverse proxy adds when it forwards a request. Their presence is proof the
 * request did not originate from a direct local connection, so the loopback exemption
 * must not apply. We never trust their VALUES (those are spoofable) — only that the
 * request was proxied at all.
 */
const FORWARDING_HEADER_NAMES = [
	'x-forwarded-for',
	'x-forwarded-host',
	'x-forwarded-proto',
	'x-real-ip',
	'forwarded',
];

/** Reads a header from either a Fetch `Headers` instance or a plain lowercased-key record. */
function readHeader(
	headers: Headers | Record<string, string | undefined> | undefined,
	name: string,
): string | undefined {
	if (!headers) return undefined;
	if (typeof (headers as Headers).get === 'function') {
		return (headers as Headers).get(name) ?? undefined;
	}
	return (headers as Record<string, string | undefined>)[name];
}

/** True when the request carries any reverse-proxy forwarding header. */
export function isForwardedRequest(
	headers: Headers | Record<string, string | undefined> | undefined,
): boolean {
	return FORWARDING_HEADER_NAMES.some((name) => {
		const value = readHeader(headers, name);
		return value !== undefined && value !== '';
	});
}

/** Extracts the token from an `Authorization: Bearer <token>` header value. */
export function bearerToken(authorizationHeader: null | string | undefined): string | undefined {
	if (!authorizationHeader) return undefined;
	const captured = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim())?.[1];
	return captured !== undefined ? captured.trim() : undefined;
}

/**
 * Shared authorization predicate, reused by the HTTP guard and the WS `open()` handler.
 *
 * `requestIsForwarded` must be true when the request carries reverse-proxy headers
 * (see {@link isForwardedRequest}). A forwarded request can never use the loopback
 * shortcut, so it must present a matching token — and is denied outright if no token
 * is configured.
 */
export function isPeerAuthorized(
	web: Pick<ResolvedWebConfig, 'allowRemote' | 'authToken'>,
	peerAddress: null | string | undefined,
	providedToken: null | string | undefined,
	requestIsForwarded: boolean,
): boolean {
	if (requestIsForwarded) {
		return web.authToken ? tokensMatch(providedToken, web.authToken) : false;
	}
	if (!web.authToken) {
		// A loopback-only panel has no token to check and never leaves the machine, so this stays
		// open: it is the default local configuration, and a peer address is not always knowable
		// (`server.requestIP` returns nothing when the app is driven without a listening server).
		// A remote-bound panel with no token is a different thing entirely -- it would answer the
		// network unauthenticated -- so it is held to loopback. `assertWebAuthTokenPresent` stops
		// that panel from binding at all; this is the second line, for a config that reaches the
		// guard some other way.
		if (!web.allowRemote) return true;
		return Boolean(peerAddress && isLoopbackAddress(peerAddress));
	}
	if (peerAddress && isLoopbackAddress(peerAddress)) return true;
	return tokensMatch(providedToken, web.authToken);
}

/** The code a refusal carries when the operation needs a web token and none is configured. */
export const OPERATOR_TOKEN_REQUIRED = 'operator-token-required';

export type OperatorTokenDecision = 'ok' | 'refused' | 'unconfigured';

/**
 * The rule for the two operations an agent must not reach: discarding working-tree changes and
 * every terminal operation. They take the configured web token from every caller, loopback
 * included, because an agent on the same machine is a loopback caller too and the loopback trust
 * above would let a plain curl through (Phillip #72003 on #71998). Peer address plays no part.
 * With no token configured there is nothing to check, so both are off.
 *
 * Starting a project's app is left out by decision (Phillip #122725 on #122711), although it runs a
 * script of the project that an agent may have edited. The panel runs such scripts without the token
 * in other places too: when it stops an app, when it restarts apps after aidd starts, and in a
 * recipe's shell steps and hooks. So a lock on Start alone would protect nothing, and it would switch
 * the button off wherever no token is configured. None of these commands gets the panel's
 * credentials: an app's scripts run with buildProjectCommandEnv, a recipe's with the shorter
 * buildToolSubprocessEnv.
 * @param web The resolved web config, or undefined when the panel has none.
 * @param providedToken The token the caller sent.
 * @returns ok, refused (missing or wrong token), or unconfigured (no token to check against).
 */
export function operatorTokenDecision(
	web: Pick<ResolvedWebConfig, 'authToken'> | undefined,
	providedToken: null | string | undefined,
): OperatorTokenDecision {
	if (!web?.authToken) return 'unconfigured';
	return tokensMatch(providedToken, web.authToken) ? 'ok' : 'refused';
}

/**
 * A route `beforeHandle` applying {@link operatorTokenDecision} to an HTTP request, reading the
 * token from the Authorization header only (the `?token=` query stays scoped to WebSocket
 * upgrades). It answers before the handler runs, so nothing is resolved or changed on a refusal:
 * 401 for a missing or wrong token, which the browser's access-token prompt handles, and 403 with
 * {@link OPERATOR_TOKEN_REQUIRED} when no token is configured.
 * @param web The resolved web config, or undefined when the panel has none.
 * @returns The hook: undefined to continue, or the refusal body.
 */
export function requireOperatorToken(web: Pick<ResolvedWebConfig, 'authToken'> | undefined) {
	return ({ request, set }: { request: Request; set: { status?: number | string } }) => {
		const token = bearerToken(request.headers.get('authorization'));
		const decision = operatorTokenDecision(web, token);
		if (decision === 'ok') return undefined;
		if (decision === 'unconfigured') {
			set.status = 403;
			return {
				code: OPERATOR_TOKEN_REQUIRED,
				error: 'This needs the panel web token, and none is configured. Set AIDD_WEB_AUTH_TOKEN and restart the panel (docs/reference/configuration.md#credentials-in-the-environment).',
			};
		}
		set.status = 401;
		return { error: 'Unauthorized' };
	};
}

/**
 * @param isTrustedHost - Whether the request's `Host` hostname may use the token-free loopback
 * access (see `buildTrustedRequestHost`). A DNS-rebinding page arrives from a loopback peer with
 * no forwarding headers, so only its foreign `Host` tells it apart; such a request must present
 * the configured token, exactly like a remote caller.
 */
export function createBearerTokenGuardPlugin(
	webConfig: Pick<ResolvedWebConfig, 'allowRemote' | 'authToken'>,
	isTrustedHost: (hostname: string) => boolean,
) {
	return new Elysia({ name: 'bearer-token-guard' }).onBeforeHandle(
		{ as: 'global' },
		({ request, server, set }) => {
			const url = new URL(request.url);
			if (!url.pathname.startsWith('/api/')) return;
			const peerAddress = server?.requestIP(request)?.address ?? null;
			const headerToken = bearerToken(request.headers.get('authorization'));
			const queryToken = WS_UPGRADE_PATHS.has(url.pathname)
				? url.searchParams.get('token')
				: null;
			const providedToken = headerToken ?? queryToken;
			const authorized = isTrustedHost(url.hostname)
				? isPeerAuthorized(
						webConfig,
						peerAddress,
						providedToken,
						isForwardedRequest(request.headers),
					)
				: webConfig.authToken
					? tokensMatch(providedToken, webConfig.authToken)
					: false;
			if (authorized) {
				return;
			}
			set.status = 401;
			return { error: 'Unauthorized' };
		},
	);
}
