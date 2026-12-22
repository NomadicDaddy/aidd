import { describe, expect, test } from 'bun:test';

import { parseStartWebArgs } from '../../scripts/lib/start-web/args.ts';
import {
	handOverFromRestartingBackend,
	stopOldBackend,
	type StopOldDeps,
} from '../../scripts/lib/start-web/restart-handoff.ts';

const TIMING = { intervalMs: 50, timeoutMs: 2_000 };

/**
 * A stand-in for a panel on a loopback port. `ownId` is the restart id it issued, or null for a
 * listener that asked for no restart: another panel that took the port while the build ran.
 */
function standInPanel(ownId: null | string) {
	const requests: string[] = [];
	const server = Bun.serve({
		async fetch(request) {
			const { pathname } = new URL(request.url);
			requests.push(`${request.method} ${pathname}`);
			if (pathname !== '/api/v1/admin/restart-handoff')
				return new Response(null, { status: 404 });
			const { handoffId } = (await request.json()) as { handoffId: string };
			if (handoffId !== ownId) return new Response(null, { status: 409 });
			setTimeout(() => void server.stop(true), 50);
			return new Response(null, { status: 202 });
		},
		hostname: '127.0.0.1',
		port: 0,
	});
	const port = server.port;
	if (port === undefined) throw new Error('the stand-in panel has no port');
	return { port, requests, server };
}

async function isServing(port: number): Promise<boolean> {
	return fetch(`http://127.0.0.1:${port}/`).then(
		() => true,
		() => false,
	);
}

describe('handOverFromRestartingBackend', () => {
	test('the panel that issued the id stops, and its port is released', async () => {
		const panel = standInPanel('id-1');
		expect(await handOverFromRestartingBackend(panel.port, 'id-1', TIMING)).toBeNull();
		expect(panel.requests).toEqual(['POST /api/v1/admin/restart-handoff']);
		expect(await isServing(panel.port)).toBe(false);
	});

	test('a different panel that took the port meanwhile is not stopped', async () => {
		const other = standInPanel(null);
		try {
			const why = await handOverFromRestartingBackend(other.port, 'id-1', TIMING);
			expect(why).toContain('not the panel that asked for this restart');
			expect(why).toContain('nothing was stopped');
			expect(other.requests).toEqual(['POST /api/v1/admin/restart-handoff']);
			expect(await isServing(other.port)).toBe(true);
		} finally {
			await other.server.stop(true);
		}
	});

	test('a panel with a restart of its own refuses another restart id', async () => {
		const other = standInPanel('id-2');
		try {
			const why = await handOverFromRestartingBackend(other.port, 'id-1', TIMING);
			expect(why).toContain('nothing was stopped');
			expect(await isServing(other.port)).toBe(true);
		} finally {
			await other.server.stop(true);
		}
	});

	test('a port with nothing on it is free already', async () => {
		const gone = standInPanel(null);
		await gone.server.stop(true);
		expect(await handOverFromRestartingBackend(gone.port, 'id-1', TIMING)).toBeNull();
	});
});

/** Stop deps that record which way the old backend was stopped. */
function recordingDeps(calls: string[]): StopOldDeps {
	return {
		handOver: async (port, handoffId) => {
			calls.push(`handOver ${port} ${handoffId}`);
			return null;
		},
		runStopWeb: () => {
			calls.push('stop:web');
			return true;
		},
		waitReleased: async (port) => {
			calls.push(`wait ${port}`);
			return true;
		},
	};
}

describe('stopOldBackend', () => {
	test('--wait-for-release only waits for the port, stopping nothing', async () => {
		const calls: string[] = [];
		const options = parseStartWebArgs([
			'--wait-for-release',
			'--wait-for-release-port',
			'3210',
		]);
		expect(await stopOldBackend(options, 4555, recordingDeps(calls))).toBe(true);
		expect(calls).toEqual(['wait 3210']);
	});

	test('the panel restart hands over by its id on its old port', async () => {
		const calls: string[] = [];
		const options = parseStartWebArgs([
			'--restart-handoff',
			'id-1',
			'--wait-for-release-port',
			'3210',
		]);
		expect(await stopOldBackend(options, 4555, recordingDeps(calls))).toBe(true);
		expect(calls).toEqual(['handOver 3210 id-1']);
	});

	test('a refused handoff refuses the start', async () => {
		const options = parseStartWebArgs(['--restart-handoff', 'id-1']);
		const deps = { ...recordingDeps([]), handOver: async () => 'not the panel' };
		expect(await stopOldBackend(options, 4555, deps)).toBe(false);
	});

	test('a plain start runs stop:web', async () => {
		const calls: string[] = [];
		expect(await stopOldBackend(parseStartWebArgs([]), 4555, recordingDeps(calls))).toBe(true);
		expect(calls).toEqual(['stop:web']);
	});
});
