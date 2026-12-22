import { Elysia } from 'elysia';
import { randomUUID } from 'node:crypto';

/**
 * Names this backend process. The Settings page reads it before a restart and waits for a
 * different one, so a restart on the same address is not mistaken for the old panel answering.
 */
const INSTANCE_ID = randomUUID();

export function createHealthRoutes() {
	return new Elysia({ prefix: '/api/v1' }).get('/health', () => ({
		instanceId: INSTANCE_ID,
		status: 'ok',
	}));
}
