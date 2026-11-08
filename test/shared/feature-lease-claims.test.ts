import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { volumeLocalityRefusal } from '../../shared/src/lib/volumeLocality.ts';
import { claimKey, writeClaim } from '../../shared/src/metadata/feature-lease-claims.ts';
import {
	createFeatureLeaseService,
	readFeatureLeaseClaims,
	reapRunFeatureLeases,
	resolveFeatureLeaseDir,
} from '../../shared/src/metadata/feature-leases.ts';
import { testTempDir } from '../_helpers/temp.ts';

// Lease design revisions 2 to 7, tests 2, 6 and 7, and the claim-level rules: a foreign claim is
// deleted only when its own holder is definitively gone (ESRCH, or a reused pid), so EPERM, an
// unreadable claim or a live writer's .tmp all count as held.

const children: { kill: () => void }[] = [];
const realKill = process.kill.bind(process);
afterEach(() => {
	process.kill = realKill;
});
afterAll(() => {
	for (const child of children) child.kill();
});

function exitedPid(): number {
	const child = Bun.spawnSync([process.execPath, '-e', 'console.log(process.pid)'], {
		stdout: 'pipe',
		windowsHide: true,
	});
	return Number(new TextDecoder().decode(child.stdout).trim());
}

function livePid(): number {
	const child = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(120000)'], {
		windowsHide: true,
	});
	children.push(child);
	return child.pid;
}

async function gitProject(): Promise<string> {
	const dir = await testTempDir('lease-claims-');
	if (Bun.spawnSync(['git', 'init', '-q', dir], { windowsHide: true }).exitCode !== 0) {
		throw new Error('git init failed');
	}
	return dir;
}

async function featureDir(projectDir: string, featureId: string): Promise<string> {
	const dir = join((await resolveFeatureLeaseDir(projectDir)) ?? '', claimKey(featureId));
	await mkdir(dir, { recursive: true });
	return dir;
}

async function placeClaim(
	projectDir: string,
	featureId: string,
	runId: string,
	pid: number,
	startId?: string,
): Promise<string> {
	const record = {
		acquiredAt: new Date().toISOString(),
		featureId,
		pid,
		runId,
		...(startId === undefined ? {} : { startId }),
	};
	return writeClaim(await featureDir(projectDir, featureId), record);
}

describe('feature lease claims', () => {
	test('a contender that loses to a live claim leaves no claim of its own behind (test 2)', async () => {
		const projectDir = await gitProject();
		await placeClaim(projectDir, 'feat', 'run-holder', livePid());
		const attempt = await createFeatureLeaseService({
			pid: process.pid,
			projectDir,
			runId: 'run-loser',
		}).acquire('feat');
		expect(attempt.acquired).toBe(false);
		if (!attempt.acquired) expect(attempt.holder?.runId).toBe('run-holder');
		const left = await readdir(await featureDir(projectDir, 'feat'));
		expect(left.filter((name) => name.startsWith('run-loser'))).toEqual([]);
		expect(left).toHaveLength(1);
	});

	test('EPERM keeps a claim: the reap keeps it, and a contender is refused (test 6)', async () => {
		const projectDir = await gitProject();
		// A pid that is really gone, made to answer EPERM, as an elevated run's pid answers an
		// unelevated web. EPERM means the process exists, so its claim must survive.
		const pid = exitedPid();
		await placeClaim(projectDir, 'feat', 'run-elevated', pid);
		process.kill = ((target: number, signal?: number | string) => {
			if (target === pid) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
			return realKill(target, signal);
		}) as typeof process.kill;
		expect(await reapRunFeatureLeases(projectDir, 'run-elevated')).toMatchObject({
			removed: 0,
		});
		const attempt = await createFeatureLeaseService({
			pid: process.pid,
			projectDir,
			runId: 'run-other',
		}).acquire('feat');
		expect(attempt.acquired).toBe(false);
		if (!attempt.acquired) expect(attempt.holder?.runId).toBe('run-elevated');
	});

	test('a live pid whose start identity differs is a reused pid, and its claim is reaped (test 7)', async () => {
		const projectDir = await gitProject();
		await placeClaim(
			projectDir,
			'feat',
			'run-gone',
			process.pid,
			'start-of-a-process-long-gone',
		);
		expect(await reapRunFeatureLeases(projectDir, 'run-gone')).toEqual({
			kept: [],
			removed: 1,
		});
	});

	test("the reap removes a gone holder's claim and keeps a live one under the same runId", async () => {
		const projectDir = await gitProject();
		await placeClaim(projectDir, 'feat-a', 'run-x', exitedPid());
		await placeClaim(projectDir, 'feat-b', 'run-x', livePid());
		const result = await reapRunFeatureLeases(projectDir, 'run-x');
		expect(result.removed).toBe(1);
		expect(result.kept.map((record) => record.featureId)).toEqual(['feat-b']);
	});

	test('an unreadable claim counts as a live unknown holder', async () => {
		const projectDir = await gitProject();
		await writeFile(join(await featureDir(projectDir, 'feat'), 'garbled.json'), '{not json');
		const attempt = await createFeatureLeaseService({
			pid: process.pid,
			projectDir,
			runId: 'run-a',
		}).acquire('feat');
		expect(attempt).toEqual({ acquired: false, holder: null });
	});

	test("a dead writer's .tmp is cleared; a live writer's is kept", async () => {
		const projectDir = await gitProject();
		const dir = await featureDir(projectDir, 'feat');
		const deadTmp = `stale.json.${String(exitedPid())}.tmp`;
		const liveTmp = `fresh.json.${String(livePid())}.tmp`;
		await writeFile(join(dir, deadTmp), '{}');
		await writeFile(join(dir, liveTmp), '{}');
		expect(
			(
				await createFeatureLeaseService({
					pid: process.pid,
					projectDir,
					runId: 'run-a',
				}).acquire('feat')
			).acquired,
		).toBe(true);
		const left = await readdir(dir);
		expect(left).not.toContain(deadTmp);
		expect(left).toContain(liveTmp);
	});

	test('the listing ignores an old-layout lease file and reports nothing unreadable', async () => {
		const projectDir = await gitProject();
		await placeClaim(projectDir, 'feat', 'run-holder', livePid());
		// The pre-claims layout kept one <key>.json file per feature at the top level.
		const leaseDir = (await resolveFeatureLeaseDir(projectDir)) ?? '';
		await writeFile(join(leaseDir, 'old-feature.json'), '{"runId":"run-old","pid":1}');
		const { claims, unreadable } = await readFeatureLeaseClaims(projectDir);
		expect(claims.map((view) => view.record?.runId)).toEqual(['run-holder']);
		expect(unreadable).toEqual([]);
	});
});

describe('volume locality', () => {
	test('macOS is refused, as Phillip decided (#40091)', async () => {
		expect(await volumeLocalityRefusal(process.cwd(), 'darwin')).toBe(
			"volume locality can't be verified on macOS",
		);
	});

	test('a platform with no check is refused', async () => {
		expect(await volumeLocalityRefusal(process.cwd(), 'freebsd')).toBe(
			"volume locality can't be verified on freebsd",
		);
	});

	test("this checkout's own volume is accepted on its platform", async () => {
		expect(await volumeLocalityRefusal(process.cwd())).toBeUndefined();
	});

	test('a path that does not resolve is refused', async () => {
		expect(
			await volumeLocalityRefusal(join(process.cwd(), 'no-such-dir-for-lease-test')),
		).toContain("can't be resolved");
	});

	test.skipIf(process.platform !== 'win32')('a UNC path is refused on Windows', async () => {
		const refusal = await volumeLocalityRefusal('\\\\localhost\\c$');
		expect(refusal).toBeDefined();
	});
});
