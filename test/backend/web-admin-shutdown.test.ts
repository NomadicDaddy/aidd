import { describe, expect, test } from 'bun:test';
import type { WebContext } from '../../backend/src/context.ts';
import { createAdminRoutes } from '../../backend/src/routes/admin.ts';

function postShutdown(app: ReturnType<typeof createAdminRoutes>): Promise<Response> {
	return app.handle(
		new Request('http://127.0.0.1:3210/api/v1/admin/shutdown', { method: 'POST' }),
	);
}

function postRestart(app: ReturnType<typeof createAdminRoutes>): Promise<Response> {
	return app.handle(
		new Request('http://127.0.0.1:3210/api/v1/admin/restart', { method: 'POST' }),
	);
}

function postHandoff(
	app: ReturnType<typeof createAdminRoutes>,
	body: Record<string, string>,
): Promise<Response> {
	return app.handle(
		new Request('http://127.0.0.1:3210/api/v1/admin/restart-handoff', {
			body: JSON.stringify(body),
			headers: { 'content-type': 'application/json' },
			method: 'POST',
		}),
	);
}

describe('admin shutdown route', () => {
	test('returns 202 and invokes requestShutdown with the api reason', async () => {
		const reasons: string[] = [];
		const context = {
			requestShutdown: (reason: string) => reasons.push(reason),
		} as unknown as WebContext;
		const response = await postShutdown(createAdminRoutes(context));
		const body = (await response.json()) as { status: string };
		expect(response.status).toBe(202);
		expect(body.status).toBe('shutting-down');
		expect(reasons).toEqual(['api']);
	});

	test('still responds 202 when no requestShutdown is wired (test harness)', async () => {
		const context = {} as unknown as WebContext;
		const response = await postShutdown(createAdminRoutes(context));
		expect(response.status).toBe(202);
	});

	test('returns 202 and invokes requestRestart with the api reason', async () => {
		const reasons: string[] = [];
		const context = {
			requestRestart: (reason: string) => {
				reasons.push(reason);
				return true;
			},
		} as unknown as WebContext;
		const response = await postRestart(createAdminRoutes(context));
		const body = (await response.json()) as { status: string };
		expect(response.status).toBe(202);
		expect(body.status).toBe('restarting');
		expect(reasons).toEqual(['api']);
	});

	test('a restart handoff with the id this backend issued returns 202', async () => {
		const ids: string[] = [];
		const context = {
			completeRestartHandoff: (handoffId: string) => {
				ids.push(handoffId);
				return handoffId === 'id-1';
			},
		} as unknown as WebContext;
		const response = await postHandoff(createAdminRoutes(context), { handoffId: 'id-1' });
		expect(response.status).toBe(202);
		expect(ids).toEqual(['id-1']);
	});

	test('a restart handoff with another id returns 409', async () => {
		const context = {
			completeRestartHandoff: () => false,
		} as unknown as WebContext;
		const response = await postHandoff(createAdminRoutes(context), { handoffId: 'id-2' });
		const body = (await response.json()) as { error: string };
		expect(response.status).toBe(409);
		expect(body.error).toContain('did not start that restart');
	});

	test('a restart handoff where none is wired returns 409', async () => {
		const response = await postHandoff(createAdminRoutes({} as unknown as WebContext), {
			handoffId: 'id-1',
		});
		expect(response.status).toBe(409);
	});

	test('a restart handoff with no id is rejected before it reaches the backend', async () => {
		const ids: string[] = [];
		const context = {
			completeRestartHandoff: (handoffId: string) => ids.push(handoffId) > 0,
		} as unknown as WebContext;
		const response = await postHandoff(createAdminRoutes(context), {});
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(response.status).toBeLessThan(500);
		expect(ids).toEqual([]);
	});

	test('returns 503 when restart is not wired', async () => {
		const context = {} as unknown as WebContext;
		const response = await postRestart(createAdminRoutes(context));
		const body = (await response.json()) as { error: string };
		expect(response.status).toBe(503);
		expect(body.error).toContain('Restart is unavailable');
	});
});
