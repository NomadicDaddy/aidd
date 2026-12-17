import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
	currentEndpointPlatform,
	type EndpointListing,
	listEndpoints,
	listLinux,
	macLiveNames,
} from '../../scripts/lib/test-run/endpoints.ts';
import {
	acquireRunLock,
	holderName,
	listenUnique,
	lockInUseReason,
	lockName,
	memberName,
	newRunToken,
} from '../../scripts/lib/test-run/run-lock.ts';
import { importPath } from '../_helpers/without-git.ts';

// remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, criteria 1-3: the lock is an
// OS-held endpoint, a killed holder frees it, liveness is read from the endpoint listing (ambiguous
// means held), and the holder endpoint appears only after the cross-token check.

const platform = currentEndpointPlatform();
const RUN_LOCK_MODULE = join(
	import.meta.dir,
	'..',
	'..',
	'scripts',
	'lib',
	'test-run',
	'run-lock.ts',
);

/** A checkout key no real run uses, so tests never meet the suite's own endpoints. */
function testKey(): string {
	return newRunToken();
}

async function listed(): Promise<ReadonlySet<string>> {
	const listing = await listEndpoints(platform);
	if (listing.kind !== 'listed') throw new Error(listing.reason);
	return listing.names;
}

describe('the run lock', () => {
	test('a live holder refuses a second acquirer, naming it, until it releases', async () => {
		const key = testKey();
		const first = await acquireRunLock(key, { pid: 4101 });
		expect(first.kind).toBe('held');
		const second = await acquireRunLock(key, { pid: 4102 });
		expect(second).toEqual({
			kind: 'refused',
			reason: 'Another bun test for this repository is already running (pid 4101)',
		});
		if (first.kind === 'held') await first.run.release();
		const third = await acquireRunLock(key, { pid: 4103 });
		expect(third.kind).toBe('held');
		if (third.kind === 'held') await third.run.release();
		expect([...(await listed())].some((name) => name.startsWith(lockName(key)))).toBe(false);
	});

	test('keys are independent', async () => {
		const a = await acquireRunLock(testKey());
		const b = await acquireRunLock(testKey());
		expect([a.kind, b.kind]).toEqual(['held', 'held']);
		if (a.kind === 'held') await a.run.release();
		if (b.kind === 'held') await b.run.release();
	});

	test('a killed holder frees the lock with nothing deleted by path', async () => {
		const key = testKey();
		const script = [
			`const m = await import(${importPath(RUN_LOCK_MODULE)});`,
			`const held = await m.acquireRunLock(${JSON.stringify(key)});`,
			'console.log(held.kind);',
			'setInterval(() => {}, 1000);',
		].join('\n');
		const child = Bun.spawn([process.execPath, '-e', script], {
			stdout: 'pipe',
			windowsHide: true,
		});
		const reader = child.stdout.getReader();
		const first = await reader.read();
		expect(new TextDecoder().decode(first.value)).toContain('held');
		expect((await acquireRunLock(key)).kind).toBe('refused');
		child.kill('SIGKILL');
		await child.exited;
		const after = await acquireRunLock(key);
		expect(after.kind).toBe('held');
		if (after.kind === 'held') await after.run.release();
	}, 30_000);

	test('a listing that cannot be read refuses and gives the lock back', async () => {
		const key = testKey();
		const held: EndpointListing = { kind: 'held', reason: 'unreadable for the test' };
		const refused = await acquireRunLock(key, { list: async () => held });
		expect(refused).toEqual({
			kind: 'refused',
			reason: 'the test-run endpoints could not be read (unreadable for the test)',
		});
		const after = await acquireRunLock(key);
		expect(after.kind).toBe('held');
		if (after.kind === 'held') await after.run.release();
	});

	// Morticia #102581 (1): a loser never shows a member, so exactly one of two racing runs is held.
	test('two acquirers racing on one key: exactly one holds it', async () => {
		for (let round = 0; round < 10; round++) {
			const key = testKey();
			const both = await Promise.all([acquireRunLock(key), acquireRunLock(key)]);
			expect(both.filter((a) => a.kind === 'held')).toHaveLength(1);
			for (const a of both) if (a.kind === 'held') await a.run.release();
		}
	});

	// A takeover's member is up throughout, so a rival is refused whichever of them wins `L`; the
	// takeover itself retries when it loses `L` (run-ownership.ts).
	test('a rival never gets in while a takeover holds its member', async () => {
		const key = testKey();
		const token = newRunToken();
		const member = await listenUnique(memberName(key, token, 4401), platform);
		for (let round = 0; round < 10; round++) {
			const [takeover, rival] = await Promise.all([
				acquireRunLock(key, { member, pid: 4401, token }),
				acquireRunLock(key, { pid: 4402 }),
			]);
			expect(rival.kind).toBe('refused');
			if (takeover.kind === 'held') await takeover.run.release();
		}
		expect((await listed()).has(member.name)).toBe(true);
		await member.close();
	});

	// Roger #102582 (3): an attempt that fails after winning `L` gives back what it opened.
	test('a failed holder bind gives the lock back and keeps only a borrowed member', async () => {
		const key = testKey();
		const token = newRunToken();
		const squatter = await listenUnique(holderName(key, token, 4501), platform);
		await expect(acquireRunLock(key, { pid: 4501, token })).rejects.toThrow();
		expect((await listed()).has(memberName(key, token, 4501))).toBe(false);
		const member = await listenUnique(memberName(key, token, 4502), platform);
		await expect(acquireRunLock(key, { member, pid: 4501, token })).rejects.toThrow();
		const names = await listed();
		expect(names.has(lockName(key))).toBe(false);
		expect(names.has(member.name)).toBe(true);
		await member.close();
		await squatter.close();
		const after = await acquireRunLock(key);
		expect(after.kind).toBe('held');
		if (after.kind === 'held') await after.run.release();
	});

	test('a listing that throws refuses and gives the lock back', async () => {
		const key = testKey();
		const refused = await acquireRunLock(key, {
			list: () => Promise.reject(new Error('listing exploded')),
		});
		expect(refused.kind).toBe('refused');
		if (refused.kind === 'refused') expect(refused.reason).toContain('listing exploded');
		const after = await acquireRunLock(key);
		expect(after.kind).toBe('held');
		if (after.kind === 'held') await after.run.release();
	});

	test('a live process of another run blocks the lock even when its holder is gone', async () => {
		const key = testKey();
		const survivor = await listenUnique(memberName(key, newRunToken(), 4201), platform);
		const refused = await acquireRunLock(key, { pid: 4202 });
		expect(refused.kind).toBe('refused');
		if (refused.kind === 'refused')
			expect(refused.reason).toContain(`pid 4201, ${survivor.name}`);
		await survivor.close();
		const after = await acquireRunLock(key, { pid: 4202 });
		expect(after.kind).toBe('held');
		if (after.kind === 'held') await after.run.release();
	});

	test('the holder endpoint appears only after the cross-token check, and goes before the lock', async () => {
		const key = testKey();
		const token = newRunToken();
		const seen: boolean[] = [];
		const acquisition = await acquireRunLock(key, {
			hooks: {
				afterLockWon: async () =>
					void seen.push((await listed()).has(holderName(key, token, 4301))),
			},
			pid: 4301,
			token,
		});
		expect(seen).toEqual([false]);
		expect((await listed()).has(holderName(key, token, 4301))).toBe(true);
		if (acquisition.kind === 'held') await acquisition.run.release();
		const names = await listed();
		expect(names.has(holderName(key, token, 4301))).toBe(false);
		expect(names.has(lockName(key))).toBe(false);
	});
});

describe('endpoint listings', () => {
	test('Linux reads abstract names and treats an unexpected shape as held', () => {
		const table = [
			'Num       RefCount Protocol Flags    Type St Inode Path',
			'0000: 00000002 00000000 00010000 0001 01 1234 @aidd-test-run-abc-m-01-7',
			'0000: 00000002 00000000 00010000 0001 01 1235 /run/other.sock',
			'0000: 00000002 00000000 00010000 0001 01 1236',
		].join('\n');
		const listing = listLinux(table);
		expect(listing).toEqual({ kind: 'listed', names: new Set(['aidd-test-run-abc-m-01-7']) });
		expect(listLinux('garbage').kind).toBe('held');
		expect(listLinux(`${table}\nshort line`).kind).toBe('held');
	});

	test('macOS keeps a silent lock file held, and drops a silent unique endpoint', async () => {
		const files = [
			'aidd-test-run-abc',
			'aidd-test-run-abc-m-01-7',
			'aidd-test-run-abc-t-02-8',
			'x',
		];
		const live = await macLiveNames(files, async (name) => name.includes('-t-'));
		expect(live).toEqual(['aidd-test-run-abc', 'aidd-test-run-abc-t-02-8']);
	});

	test('macOS fails closed on a lock file no process answers, naming the recovery step', async () => {
		const reason = await lockInUseReason(
			'abc',
			'mac',
			async () => ({ kind: 'listed', names: new Set() }),
			async () => false,
		);
		expect(reason).toContain('aidd-test-run-abc');
		expect(reason).toContain('Delete that file to recover');
	});
});
