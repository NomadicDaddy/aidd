import { existsSync } from 'node:fs';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
	type AdmissionInput,
	admitToRun,
	PHASE_ENV,
	RUN_ENV,
} from '../../scripts/lib/test-run/admission.ts';
import {
	currentEndpointPlatform,
	type EndpointListing,
	listEndpoints,
} from '../../scripts/lib/test-run/endpoints.ts';
import {
	phaseMarkName,
	type PhaseMarks,
	phaseMarksIn,
} from '../../scripts/lib/test-run/phase-marks.ts';
import {
	acquireRunLock,
	listenUnique,
	memberName,
	newRunToken,
	phaseName,
	type RunAcquisition,
} from '../../scripts/lib/test-run/run-lock.ts';
import { sweepOrphanTestTempTrees } from '../../scripts/lib/test-temp-root.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, criteria 4-6 (plan r7):
// a token for this checkout is honoured only while the OS lists the delegation that proves it, it
// never falls back to a fresh run, and an acquirer or sweeper paused at any boundary never meets a
// live, admitted process of another run.

const platform = currentEndpointPlatform();
const list = () => listEndpoints(platform);
/** Marks of this file's own, so tests never touch the shared phase marks. */
const marks = phaseMarksIn(testTempDirSync('phase-marks-'));

function input(key: string, token: string, extra: Partial<AdmissionInput> = {}): AdmissionInput {
	return {
		env: { [RUN_ENV]: `${key}:${token}` },
		key,
		list,
		marks,
		pid: 5001,
		platform,
		ppid: 5000,
		role: 'worker',
		waitMs: 300,
		...extra,
	};
}

async function hold(
	key: string,
	token: string,
	pid: number,
): Promise<{ kind: 'held' } & RunAcquisition> {
	const acquisition = await acquireRunLock(key, { pid, token });
	if (acquisition.kind !== 'held') throw new Error(acquisition.reason);
	return acquisition;
}

describe('admission', () => {
	test('no token, or a token for another checkout, starts fresh', async () => {
		const key = newRunToken();
		expect(await admitToRun(input(key, 'ab', { env: {} }))).toEqual({ kind: 'fresh' });
		expect(await admitToRun(input(key, 'ab', { env: { [RUN_ENV]: `other:ab` } }))).toEqual({
			kind: 'fresh',
		});
	});

	test('a malformed marker for this checkout refuses instead of starting fresh', async () => {
		const key = newRunToken();
		for (const value of [
			key,
			`${key}:`,
			`${key}:XYZ`,
			`${key}:abc`,
			`${key}:${newRunToken()}:x`,
		]) {
			const admission = await admitToRun(input(key, 'ab', { env: { [RUN_ENV]: value } }));
			expect(admission.kind).toBe('refused');
			if (admission.kind === 'refused') expect(admission.reason).toContain('malformed');
		}
		const fresh = await acquireRunLock(key);
		expect(fresh.kind).toBe('held');
		if (fresh.kind === 'held') await fresh.run.release();
	});

	test('a delegate is admitted only on its own parent holder', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const holder = await hold(key, token, 5000);
		const admitted = await admitToRun(input(key, token, { role: 'delegate' }));
		expect(admitted.kind).toBe('admitted');
		if (admitted.kind === 'admitted') await admitted.member.close();
		const stranger = await admitToRun(input(key, token, { ppid: 5999, role: 'delegate' }));
		expect(stranger.kind).toBe('refused');
		await holder.run.release();
	});

	test('a worker waits for its phase endpoint, and the bun test process itself matches by pid', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const gen = newRunToken();
		const holder = await hold(key, token, 4999);
		const env = { [PHASE_ENV]: gen, [RUN_ENV]: `${key}:${token}` };
		const waiting = admitToRun(input(key, token, { env, waitMs: 3_000 }));
		await Bun.sleep(400);
		const phase = await listenUnique(phaseName(key, token, gen, 5000), platform);
		const early = await waiting;
		expect(early.kind).toBe('admitted');
		const serial = await admitToRun(input(key, token, { env, pid: 5000, ppid: 4999 }));
		expect(serial.kind).toBe('admitted');
		// Roger #102582 (1): the serial process marked its phase, so a bun test its body starts (same
		// nonce, its ppid the phase pid) is refused; Bun's coordinator never marks, so its workers are not.
		const nested = await admitToRun(input(key, token, { env, pid: 5002 }));
		expect(nested.kind).toBe('refused');
		if (nested.kind === 'refused') expect(nested.reason).toContain('started inside run');
		// Roger #102595: the serial process dies, so its member goes, while run-tests still lists P
		// and T. The mark outlives it, so a nested process polling now is still refused.
		for (const a of [early, serial]) if (a.kind === 'admitted') await a.member.close();
		const late = await admitToRun(input(key, token, { env, pid: 5003 }));
		expect(late.kind).toBe('refused');
		if (late.kind === 'refused') expect(late.reason).toContain('started inside run');
		await phase.close();
		await holder.run.release();
	});

	// Roger #102608: the worker's listing saw P and T, then run-tests closed P and cleared the mark
	// before the worker looked for it. The worker confirms P and T in a later listing, so it never
	// admits itself on the stale one.
	test('a worker whose phase closes and clears its mark after its listing is refused', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const gen = newRunToken();
		const holder = await hold(key, token, 4999);
		const phase = await listenUnique(phaseName(key, token, gen, 5000), platform);
		const mark = phaseMarkName(key, token, gen);
		marks.mark(mark);
		let phaseEnded = false;
		const staleThenFresh = async (): Promise<EndpointListing> => {
			const listing = await listEndpoints(platform);
			if (!phaseEnded) {
				phaseEnded = true;
				await phase.close();
				marks.clear(mark);
			}
			return listing;
		};
		const env = { [PHASE_ENV]: gen, [RUN_ENV]: `${key}:${token}` };
		const worker = await admitToRun(input(key, token, { env, list: staleThenFresh }));
		expect(phaseEnded).toBe(true);
		expect(worker.kind).toBe('refused');
		await holder.run.release();
	});

	test('a phase process that cannot mark its phase refuses and gives up its member', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const gen = newRunToken();
		const holder = await hold(key, token, 4999);
		const phase = await listenUnique(phaseName(key, token, gen, 5000), platform);
		const readOnly: PhaseMarks = {
			clear: () => {},
			mark: () => {
				throw new Error('read-only for the test');
			},
			marked: () => false,
		};
		const env = { [PHASE_ENV]: gen, [RUN_ENV]: `${key}:${token}` };
		const refused = await admitToRun(
			input(key, token, { env, marks: readOnly, pid: 5000, ppid: 4999 }),
		);
		expect(refused.kind).toBe('refused');
		if (refused.kind === 'refused') expect(refused.reason).toContain('could not be marked');
		const names = await listEndpoints(platform);
		if (names.kind === 'listed')
			expect(names.names.has(memberName(key, token, 5000))).toBe(false);
		await phase.close();
		await holder.run.release();
	});

	test('a phase endpoint from an earlier phase never admits a worker of a new one', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const holder = await hold(key, token, 4999);
		const stale = await listenUnique(phaseName(key, token, 'aa', 5000), platform);
		const env = { [PHASE_ENV]: 'bb', [RUN_ENV]: `${key}:${token}` };
		expect((await admitToRun(input(key, token, { env }))).kind).toBe('refused');
		await stale.close();
		await holder.run.release();
	});

	test('a lost holder refuses loudly and never takes the free lock', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const env = { [PHASE_ENV]: 'cc', [RUN_ENV]: `${key}:${token}` };
		const refused = await admitToRun(input(key, token, { env }));
		expect(refused).toEqual({
			kind: 'refused',
			reason: `run ${token} lost its lock holder before this process was admitted; that run has failed`,
		});
		const fresh = await acquireRunLock(key);
		expect(fresh.kind).toBe('held');
		if (fresh.kind === 'held') await fresh.run.release();
	});

	test('a nested run inherits the token and is refused, naming its parent run', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const holder = await hold(key, token, 4999);
		const parentWorker = await listenUnique(memberName(key, token, 5000), platform);
		const refused = await admitToRun(
			input(key, token, { env: { [PHASE_ENV]: 'dd', [RUN_ENV]: `${key}:${token}` } }),
		);
		expect(refused.kind).toBe('refused');
		if (refused.kind === 'refused') expect(refused.reason).toContain('started inside run');
		await parentWorker.close();
		await holder.run.release();
	});

	test('a listing that cannot be read refuses, never admits and never starts fresh', async () => {
		const key = newRunToken();
		const refused = await admitToRun(
			input(key, 'ee', { list: async () => ({ kind: 'held', reason: 'unreadable' }) }),
		);
		expect(refused.kind).toBe('refused');
	});
});

describe('acquirers and sweepers racing a run', () => {
	test('an acquirer paused after winning the lock refuses a member that came up meanwhile', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const gone = await hold(key, token, 4999);
		await gone.run.release();
		let member: Awaited<ReturnType<typeof admitToRun>> | undefined;
		const rival = await acquireRunLock(key, {
			hooks: {
				afterLockWon: async () => {
					member = await admitToRun(input(key, token, { waitMs: 200 }));
				},
			},
		});
		expect(member?.kind).toBe('refused');
		expect(rival.kind).toBe('held');
		if (rival.kind === 'held') await rival.run.release();
	});

	test('a worker paused after its member is up blocks a rival, and is then refused itself', async () => {
		const key = newRunToken();
		const token = newRunToken();
		const gone = await hold(key, token, 4999);
		await gone.run.release();
		let rival: RunAcquisition | undefined;
		const worker = await admitToRun(
			input(key, token, {
				hooks: {
					afterMemberListening: async () => void (rival = await acquireRunLock(key)),
				},
				waitMs: 200,
			}),
		);
		expect(rival?.kind).toBe('refused');
		expect(worker.kind).toBe('refused');
	});

	test('the orphan sweep leaves a tree while a process of its run lives, and takes it after', async () => {
		const key = newRunToken();
		const tree = join(tmpdir(), `aidd-tests-${key}`);
		await mkdir(tree, { recursive: true });
		await writeFile(join(tree, 'fixture.txt'), 'in use\n');
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		await utimes(tree, old, old);
		const onlyThisKey = (k: string): Promise<RunAcquisition> =>
			k === key
				? acquireRunLock(k)
				: Promise.resolve({ kind: 'refused', reason: 'not this test' });
		const live = await listenUnique(memberName(key, newRunToken(), 5101), platform);
		try {
			await sweepOrphanTestTempTrees(process.cwd(), onlyThisKey);
			expect(existsSync(join(tree, 'fixture.txt'))).toBe(true);
			await live.close();
			await sweepOrphanTestTempTrees(process.cwd(), onlyThisKey);
			expect(existsSync(tree)).toBe(false);
		} finally {
			await removeTempTree(tree);
		}
	});
});
