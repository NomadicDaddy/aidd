import { EventEmitter } from 'node:events';

import { describe, expect, test } from 'bun:test';

import {
	endpointAddress,
	MAC_SOCKET_PATH_MAX,
	probeAnswers,
	type ProbeSocket,
} from '../../scripts/lib/test-run/endpoints.ts';
import {
	holderName,
	lockName,
	memberName,
	phaseName,
} from '../../scripts/lib/test-run/run-lock.ts';

// remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, criterion 2 (macOS), after
// R23 on b2d1310a: every macOS address fits a socket path (Morticia #102581), and a connect probe
// calls an endpoint gone only on a refusal or a missing file (Roger #102582).

/** A client socket that does what `act` tells it, and records whether it was destroyed. */
function fakeSocket(act: (socket: EventEmitter) => void): {
	destroyed: () => boolean;
	open: () => ProbeSocket;
} {
	let destroyed = false;
	const open = (): ProbeSocket => {
		const socket = new EventEmitter();
		queueMicrotask(() => act(socket));
		return Object.assign(socket, { destroy: () => (destroyed = true) });
	};
	return { destroyed: () => destroyed, open };
}

function failsWith(code: string): (socket: EventEmitter) => void {
	return (socket) => socket.emit('error', Object.assign(new Error(code), { code }));
}

describe('macOS endpoints', () => {
	test('the longest endpoint name still fits a macOS socket path', () => {
		const hex = 'f'.repeat(16);
		const pid = 4_194_304;
		const names = [
			lockName(hex),
			holderName(hex, hex, pid),
			memberName(hex, hex, pid),
			phaseName(hex, hex, hex, pid),
		];
		for (const name of names) {
			const bytes = Buffer.byteLength(endpointAddress(name, 'mac'));
			expect(bytes).toBeLessThanOrEqual(MAC_SOCKET_PATH_MAX);
		}
	});

	test('only a refused connect or a missing file counts as gone', async () => {
		expect(await probeAnswers(fakeSocket(failsWith('ECONNREFUSED')).open, 1_000)).toBe(false);
		expect(await probeAnswers(fakeSocket(failsWith('ENOENT')).open, 1_000)).toBe(false);
		for (const code of ['EACCES', 'EMFILE', 'EAGAIN', 'ETIMEDOUT']) {
			expect(await probeAnswers(fakeSocket(failsWith(code)).open, 1_000)).toBe(true);
		}
	});

	test('an answer is held, and so is silence past the timeout', async () => {
		const answering = fakeSocket((socket) => socket.emit('connect'));
		expect(await probeAnswers(answering.open, 1_000)).toBe(true);
		expect(answering.destroyed()).toBe(true);
		const silent = fakeSocket(() => {});
		expect(await probeAnswers(silent.open, 20)).toBe(true);
		expect(silent.destroyed()).toBe(true);
	});
});
