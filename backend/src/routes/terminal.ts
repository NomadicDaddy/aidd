import type { TerminalClientFrame, TerminalServerFrame } from 'aidd-shared/contracts/terminal';

import { Elysia, t } from 'elysia';

import type { WebContext } from '../context.ts';
import type { TerminalAttachment } from '../services/terminal/sessionManager.ts';

import { webLogger } from '../logger.ts';
import { buildAllowedOrigins } from '../originPolicy.ts';
import {
	bearerToken,
	OPERATOR_TOKEN_REQUIRED,
	operatorTokenDecision,
	requireOperatorToken,
} from '../plugins/bearerTokenGuard.ts';
import {
	TerminalLimitError,
	TerminalSpawnError,
	TerminalUnavailableError,
} from '../services/terminal/sessionManager.ts';
import { isWebSocketUpgradeAuthorized } from './ws.ts';

function parseClientFrame(raw: unknown): null | TerminalClientFrame {
	// Elysia may hand the message over pre-parsed (object) or as the raw string.
	const value = typeof raw === 'string' ? safeJsonParse(raw) : raw;
	if (!value || typeof value !== 'object') return null;
	const frame = value as Record<string, unknown>;
	if (frame.type === 'input' && typeof frame.data === 'string') {
		return { data: frame.data, type: 'input' };
	}
	if (
		frame.type === 'resize' &&
		typeof frame.cols === 'number' &&
		typeof frame.rows === 'number'
	) {
		return { cols: frame.cols, rows: frame.rows, type: 'resize' };
	}
	if (frame.type === 'ack' && typeof frame.chars === 'number') {
		return { chars: frame.chars, type: 'ack' };
	}
	if (frame.type === 'ping') return { type: 'ping' };
	return null;
}

function safeJsonParse(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

/**
 * Why a terminal socket must close before it attaches, or null when it may attach. The HTTP guard
 * may not run for upgrades, so the broadcast socket's token and origin gate runs here too, then the
 * operator rule the terminal's HTTP routes apply. A browser cannot set headers on a socket, so the
 * upgrade keeps its query token, with the Authorization header taking precedence.
 * @param web The resolved web config, or undefined when the panel has none.
 * @param allowedOrigins The origins the panel accepts.
 * @param upgrade The upgrade's headers, query and peer address.
 * @param upgrade.headers The upgrade request's headers.
 * @param upgrade.query The upgrade URL's query values.
 * @param upgrade.remoteAddress The peer address.
 * @returns The close code and reason, or null.
 */
function socketRefusal(
	web: undefined | WebContext['config']['web'],
	allowedOrigins: Set<string>,
	upgrade: {
		headers: Record<string, string | undefined>;
		query: Record<string, string | undefined> | undefined;
		remoteAddress: string;
	},
): { code: number; reason: string } | null {
	if (!web) return { code: 1011, reason: 'web config missing' };
	if (!isWebSocketUpgradeAuthorized(web, upgrade)) return { code: 1008, reason: 'not allowed' };
	const origin = upgrade.headers.origin;
	if (origin && !allowedOrigins.has(origin)) return { code: 1008, reason: 'origin not allowed' };
	const queryToken = typeof upgrade.query?.token === 'string' ? upgrade.query.token : undefined;
	const decision = operatorTokenDecision(
		web,
		bearerToken(upgrade.headers.authorization) ?? queryToken,
	);
	if (decision === 'ok') return null;
	return {
		code: 1008,
		reason: decision === 'unconfigured' ? OPERATOR_TOKEN_REQUIRED : 'not allowed',
	};
}

/**
 * REST + WebSocket surface for the embedded terminal pane. REST manages session lifecycle
 * (detected shells, get-or-create, kill); the socket carries the interactive byte streams.
 * Unlike `/api/v1/ws` (broadcast hub), each terminal socket is attached to one PTY session and
 * receives frames via its own per-connection send — the hub is not involved.
 */
export function createTerminalRoutes(context: WebContext) {
	const manager = context.terminalSessionManager;
	const web = context.config.web;
	const allowedOrigins = web ? buildAllowedOrigins(web) : new Set<string>();
	// ws.id -> the attachment registered with the session manager, so close() can detach it.
	const attachments = new Map<string, { attachment: TerminalAttachment; sessionId: string }>();

	// Every terminal operation opens or drives an operator shell, which holds the credentials an
	// agent's own shell has stripped, so each needs the web token even from loopback, checked before
	// the session manager is consulted (see operatorTokenDecision). The socket checks it in open().
	const operatorOnly = { beforeHandle: requireOperatorToken(web) };

	return new Elysia({ prefix: '/api/v1' })
		.get(
			'/terminal/shells',
			({ set }) => {
				if (!manager.available) {
					set.status = 503;
					return { error: 'terminal support unavailable on this host' };
				}
				return { shells: manager.listShells() };
			},
			operatorOnly,
		)
		.get('/terminal/sessions', () => ({ sessions: manager.listSessions() }), operatorOnly)
		.post(
			'/terminal/sessions',
			({ body, set }) => {
				try {
					return manager.create({
						...(body?.cwd ? { cwd: body.cwd } : {}),
						...(body?.shellId ? { shellId: body.shellId } : {}),
					});
				} catch (err) {
					if (err instanceof TerminalUnavailableError) {
						set.status = 503;
						return { error: err.message };
					}
					if (err instanceof TerminalLimitError) {
						set.status = 409;
						return { error: err.message };
					}
					if (err instanceof TerminalSpawnError) {
						set.status = 400;
						return { error: err.message };
					}
					throw err;
				}
			},
			{
				...operatorOnly,
				body: t.Optional(
					t.Object({ cwd: t.Optional(t.String()), shellId: t.Optional(t.String()) }),
				),
			},
		)
		.delete(
			'/terminal/sessions/:sessionId',
			({ params, set }) => {
				if (!manager.kill(params.sessionId)) {
					set.status = 404;
					return { error: 'session not found' };
				}
				return { ok: true };
			},
			operatorOnly,
		)
		.ws('/terminal/ws', {
			close(ws) {
				const entry = attachments.get(ws.id);
				if (!entry) return;
				attachments.delete(ws.id);
				// Detach only — the PTY session deliberately survives socket loss so the pane
				// can reattach after a page reload.
				manager.detach(entry.sessionId, entry.attachment);
			},
			message(ws, raw) {
				const entry = attachments.get(ws.id);
				if (!entry) return;
				const frame = parseClientFrame(raw);
				if (!frame) {
					webLogger.debug({ wsId: ws.id }, 'terminal ws: ignoring malformed frame');
					return;
				}
				if (frame.type === 'input') {
					manager.write(entry.sessionId, frame.data);
				} else if (frame.type === 'resize') {
					manager.resize(entry.sessionId, frame.cols, frame.rows);
				} else if (frame.type === 'ack') {
					manager.ack(entry.sessionId, entry.attachment, frame.chars);
				} else {
					entry.attachment.send({ type: 'pong' });
				}
			},
			open(ws) {
				const query = ws.data.query as Record<string, string | undefined> | undefined;
				const refusal = socketRefusal(web, allowedOrigins, {
					headers: ws.data.headers,
					query,
					remoteAddress: ws.remoteAddress,
				});
				if (refusal) {
					ws.close(refusal.code, refusal.reason);
					return;
				}
				const sessionId = typeof query?.session === 'string' ? query.session : '';
				const attachment: TerminalAttachment = {
					send: (frame: TerminalServerFrame) => ws.send(JSON.stringify(frame)),
				};
				const hello = manager.attach(sessionId, attachment);
				if (!hello) {
					attachment.send({
						code: 'session-not-found',
						message:
							'terminal session not found; create one via POST /terminal/sessions',
						type: 'error',
					});
					ws.close(1008, 'session not found');
					return;
				}
				attachments.set(ws.id, { attachment, sessionId });
				attachment.send(hello);
			},
		});
}
