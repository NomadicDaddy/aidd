import { describe, expect, test } from 'bun:test';

import { createHealthRoutes } from '../../backend/src/routes/health.ts';

async function health(): Promise<{ instanceId: string; status: string }> {
	const response = await createHealthRoutes().handle(
		new Request('http://127.0.0.1:3210/api/v1/health'),
	);
	expect(response.status).toBe(200);
	return (await response.json()) as { instanceId: string; status: string };
}

describe('health route', () => {
	test('answers ok with this process instance id, the same on every request', async () => {
		const first = await health();
		const second = await health();
		expect(first.status).toBe('ok');
		expect(first.instanceId).toMatch(/^[0-9a-f-]{36}$/);
		expect(second.instanceId).toBe(first.instanceId);
	});
});
