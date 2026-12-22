import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import {
	handOverFromRestartingBackend,
	recordedBackendPid,
	waitForOwnBackend,
} from '../../scripts/lib/start-web/readiness.ts';
import { stopBlocksStart } from '../../scripts/start-web.ts';

import { testTempDir } from '../_helpers/temp.ts';

const temps: string[] = [];
afterEach(async () => {
	for (const dir of temps.splice(0)) await removeTempTree(dir);
});

describe('start-web stop result', () => {
	test('starts only after stop:web exits 0', () => {
		expect(stopBlocksStart(0)).toBe(false);
		// 2: stop-web refused to force-kill, or found an orphaned or foreign listener.
		expect(stopBlocksStart(1)).toBe(true);
		expect(stopBlocksStart(2)).toBe(true);
		// null: stop-web itself was killed by a signal.
		expect(stopBlocksStart(null)).toBe(true);
	});
});

describe('start-web readiness', () => {
	const portOpen = () => Promise.resolve(true);

	test('an old backend answering the port is not the new one', async () => {
		const outcome = await waitForOwnBackend(
			100,
			{ exitCode: () => null, portOpen, recordedPid: () => 99 },
			50,
			10,
		);
		expect(outcome).toBe('timeout');
	});

	test('ready once the spawned backend has recorded its own pid and the port answers', async () => {
		const outcome = await waitForOwnBackend(
			100,
			{ exitCode: () => null, portOpen, recordedPid: () => 100 },
			1_000,
			10,
		);
		expect(outcome).toBe('ready');
	});

	test('reports a spawned backend that exits instead of waiting out the timeout', async () => {
		const started = Date.now();
		const outcome = await waitForOwnBackend(
			100,
			{ exitCode: () => 1, portOpen, recordedPid: () => 99 },
			30_000,
			10,
		);
		expect(outcome).toBe('exited');
		expect(Date.now() - started).toBeLessThan(1_000);
	});

	test('reads the recorded pid without ever deleting a half-written file', async () => {
		const logs = await testTempDir('aidd-start-web-ready-');
		temps.push(logs);
		const path = join(logs, 'backend.pid');
		await writeFile(path, '{"pid":12', 'utf8');
		expect(recordedBackendPid(logs)).toBeNull();
		expect(existsSync(path)).toBe(true);
		await writeFile(path, '{"pid":1234,"startId":"x"}\n', 'utf8');
		expect(recordedBackendPid(logs)).toBe(1234);
	});
});

describe('handOverFromRestartingBackend', () => {
	test('asks the restarting backend to shut down, then waits for its port', async () => {
		// A stand-in for the panel that asked for the restart: it keeps serving until start:web
		// calls its shutdown endpoint, and then releases the port.
		const requests: string[] = [];
		const panel = Bun.serve({
			fetch(request) {
				const { pathname } = new URL(request.url);
				requests.push(`${request.method} ${pathname}`);
				if (pathname === '/api/v1/admin/shutdown')
					setTimeout(() => void panel.stop(true), 50);
				return new Response(null, { status: 202 });
			},
			hostname: '127.0.0.1',
			port: 0,
		});
		const port = panel.port;
		if (port === undefined) throw new Error('the stand-in panel has no port');
		expect(await handOverFromRestartingBackend(port, 50, 5_000)).toBe(true);
		expect(requests).toEqual(['POST /api/v1/admin/shutdown']);
	});

	test('a port that is already free hands over at once', async () => {
		const asked: number[] = [];
		const free = Bun.serve({ fetch: () => new Response(null), hostname: '127.0.0.1', port: 0 });
		const port = free.port;
		await free.stop(true);
		if (port === undefined) throw new Error('no port');
		const handedOver = await handOverFromRestartingBackend(port, 50, 1_000, async (asking) => {
			asked.push(asking);
			return false;
		});
		expect(handedOver).toBe(true);
		expect(asked).toEqual([port]);
	});
});
