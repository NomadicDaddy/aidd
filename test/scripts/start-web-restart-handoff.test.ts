import { afterEach, describe, expect, test } from 'bun:test';

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { restartSignalPath } from '../../backend/src/restartSignal.ts';
import {
	clearLeftoverRestartSignals,
	handOverFromRestartingBackend,
} from '../../scripts/lib/start-web/restart-handoff.ts';
import { readProcessEntry } from '../../shared/src/lib/processTable.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

const TIMING = { intervalMs: 50, timeoutMs: 5_000 };
const SHORT = { intervalMs: 50, timeoutMs: 500 };
const temps: string[] = [];
const children: Bun.Subprocess[] = [];

afterEach(async () => {
	for (const child of children.splice(0)) child.kill();
	for (const dir of temps.splice(0)) await removeTempTree(dir);
});

async function logsDir(): Promise<string> {
	const dir = await testTempDir('aidd-restart-handoff-');
	temps.push(dir);
	return dir;
}

type Behaviour = 'claims-then-lingers' | 'ignores' | 'obeys';

/**
 * A stand-in for the backend that asked for the restart: a real process that, when its signal
 * appears, removes it and exits (`obeys`), removes it and exits 700 ms later, or never looks.
 */
async function requester(logs: string, behaviour: Behaviour = 'obeys') {
	const id = randomUUID();
	const signal = restartSignalPath(logs, id);
	const onSignal =
		behaviour === 'obeys'
			? 'process.exit(0);'
			: 'clearInterval(t); setTimeout(() => process.exit(0), 700);';
	const watch =
		behaviour === 'ignores'
			? 'setInterval(() => {}, 1000);'
			: `const fs = require('node:fs'); const t = setInterval(() => { try { fs.unlinkSync(${JSON.stringify(signal)}); ${onSignal} } catch {} }, 20);`;
	const child = Bun.spawn([process.execPath, '-e', watch], {
		stdio: ['ignore', 'ignore', 'ignore'],
	});
	children.push(child);
	const startId = (await readProcessEntry(child.pid))?.startId ?? null;
	return { child, from: { id, pid: child.pid, startId }, signal };
}

describe('handOverFromRestartingBackend', () => {
	test('signals the backend that asked, then waits until that process is gone', async () => {
		const logs = await logsDir();
		const asker = await requester(logs);
		expect(await handOverFromRestartingBackend(logs, asker.from, TIMING)).toBeNull();
		expect(await asker.child.exited).toBe(0);
		expect(existsSync(asker.signal)).toBe(false);
	});

	test('a listener on the port is never contacted: nothing is sent to any address', async () => {
		// Another panel took the port while the build ran. The hand-over only writes a file and
		// watches the requester's process, so this listener sees no request and keeps serving.
		const requests: string[] = [];
		const other = Bun.serve({
			fetch: (request) => {
				requests.push(request.url);
				return new Response('ok');
			},
			hostname: '127.0.0.1',
			port: 0,
		});
		try {
			const logs = await logsDir();
			const asker = await requester(logs);
			expect(await handOverFromRestartingBackend(logs, asker.from, TIMING)).toBeNull();
			expect(requests).toEqual([]);
			expect((await fetch(`http://127.0.0.1:${other.port}/`)).ok).toBe(true);
		} finally {
			await other.stop(true);
		}
	});

	test('a requester that never takes the signal: it is withdrawn and the panel keeps serving', async () => {
		const logs = await logsDir();
		const asker = await requester(logs, 'ignores');
		const why = await handOverFromRestartingBackend(logs, asker.from, SHORT);
		expect(why).toContain('it was withdrawn and that panel keeps serving');
		expect(existsSync(asker.signal)).toBe(false);
		expect(asker.child.exitCode).toBeNull();
	});

	test('the withdrawal race: a requester that took the signal first is waited for', async () => {
		// It removes the signal at once but exits only after start:web's first wait ran out. The
		// withdrawal then finds the signal gone, so start:web knows it was taken and waits again.
		const logs = await logsDir();
		const asker = await requester(logs, 'claims-then-lingers');
		expect(await handOverFromRestartingBackend(logs, asker.from, SHORT)).toBeNull();
		expect(await asker.child.exited).toBe(0);
	});

	test('a requester already gone needs no signal', async () => {
		const logs = await logsDir();
		const asker = await requester(logs, 'ignores');
		asker.child.kill();
		await asker.child.exited;
		expect(await handOverFromRestartingBackend(logs, asker.from, TIMING)).toBeNull();
		expect(existsSync(asker.signal)).toBe(false);
	});

	test('a process that reuses the requester pid is not waited on', async () => {
		// Same pid, a different start id: the requester itself is gone.
		const logs = await logsDir();
		const other = await requester(logs, 'ignores');
		const from = { ...other.from, startId: 'not-this-process' };
		const startedAt = Date.now();
		expect(await handOverFromRestartingBackend(logs, from, TIMING)).toBeNull();
		expect(Date.now() - startedAt).toBeLessThan(TIMING.timeoutMs);
	});

	test('liveness that is unknown or cannot be read never lets the start go on', async () => {
		const logs = await logsDir();
		const from = { id: randomUUID(), pid: 4321, startId: null };
		const unknown = await handOverFromRestartingBackend(
			logs,
			from,
			SHORT,
			async () => 'unknown',
		);
		expect(unknown).toContain('withdrawn');
		const failing = async (): Promise<'dead'> => {
			throw new Error('process table unreadable');
		};
		const unreadable = await handOverFromRestartingBackend(
			logs,
			{ ...from, id: randomUUID() },
			SHORT,
			failing,
		);
		expect(unreadable).toContain('withdrawn');
	});

	test('a signal that cannot be created stops nothing', async () => {
		const logs = await logsDir();
		const asker = await requester(logs, 'ignores');
		mkdirSync(asker.signal);
		const why = await handOverFromRestartingBackend(logs, asker.from, TIMING);
		expect(why).toContain('could not signal the restarting panel (EEXIST)');
		expect(why).toContain('nothing was stopped');
	});
});

describe('clearLeftoverRestartSignals', () => {
	test('removes restart signals left behind, and nothing else', async () => {
		const logs = await logsDir();
		const leftovers = [randomUUID(), randomUUID()].map((id) => restartSignalPath(logs, id));
		for (const path of leftovers) writeFileSync(path, 'x', 'utf8');
		writeFileSync(join(logs, 'restart-handoff-not-a-uuid.go'), 'x', 'utf8');
		writeFileSync(join(logs, 'start-web.log'), 'x', 'utf8');
		expect(clearLeftoverRestartSignals(logs)).toEqual([]);
		expect(readdirSync(logs).sort()).toEqual([
			'restart-handoff-not-a-uuid.go',
			'start-web.log',
		]);
	});

	test('names a leftover it could not remove', async () => {
		const logs = await logsDir();
		const path = restartSignalPath(logs, randomUUID());
		mkdirSync(path);
		expect(clearLeftoverRestartSignals(logs)).toEqual([path.slice(logs.length + 1)]);
	});
});
