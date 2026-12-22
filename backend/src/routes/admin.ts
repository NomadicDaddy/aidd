import { Elysia, t } from 'elysia';

import type { WebContext } from '../context.ts';

/**
 * Administrative control of the running web backend.
 *
 * `POST /api/v1/admin/shutdown` triggers the same graceful shutdown path as a
 * SIGINT/SIGTERM signal: close the listener, force-drop active connections, and
 * tear down the DB worker. This exists because Windows has no reliable way to
 * deliver a catchable termination signal to a detached backend — `scripts/stop-web.ts`
 * calls this endpoint so Bun closes its own socket cleanly, rather than `taskkill /F`
 * which abandons the socket and leaves an orphaned port binding.
 *
 * Authorization follows the same model as the rest of `/api/*`: loopback callers
 * (the local stopper) are exempt from the bearer-token guard; off-host callers must
 * present the token. Restart starts a detached start:web supervisor and keeps
 * serving: the supervisor builds a stale frontend first, then posts the restart's
 * id to /restart-handoff, which stops this backend only for an id it issued. A
 * refused build never posts, so the panel stays up, and a different listener that
 * took the port answers 409 and is not stopped.
 */
export function createAdminRoutes(context: WebContext) {
	return new Elysia({ prefix: '/api/v1/admin' })
		.post(
			'/restart-handoff',
			({ body, set }) => {
				if (!context.completeRestartHandoff?.(body.handoffId)) {
					set.status = 409;
					return { error: 'This backend did not start that restart.' };
				}
				set.status = 202;
				return { status: 'shutting-down' };
			},
			{ body: t.Object({ handoffId: t.String({ maxLength: 100, minLength: 1 }) }) },
		)
		.post('/shutdown', ({ set }) => {
			set.status = 202;
			context.requestShutdown?.('api');
			return { status: 'shutting-down' };
		})
		.post('/restart', ({ set }) => {
			if (!context.requestRestart?.('api')) {
				set.status = 503;
				return { error: 'Restart is unavailable in this process.' };
			}
			set.status = 202;
			return { status: 'restarting' };
		});
}
