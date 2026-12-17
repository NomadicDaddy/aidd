import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { parseArgs } from '../../shared/src/args/parse.ts';
import { validateParsedArgs } from '../../shared/src/args/validate.ts';
import { featureSchema, heldForReview } from '../../shared/src/metadata/features.ts';
import { appendLanding, readHeldRuns, readLandings } from '../../shared/src/runs/held-runs.ts';
import { classifyWebRun, isParkedStopReason } from '../../shared/src/runs/outcome.ts';
import { testTempDir } from '../_helpers/temp.ts';

// worktree-run-holds-branch-for-review, slice A: the shared pieces a hold is read through.

const heldContext = {
	held: { branch: 'aidd/run-r1', head: 'a'.repeat(40), runId: 'r1', worktree: 'D:/wt/r1' },
	kind: 'held-for-review' as const,
	parkedAt: '2026-12-17T00:00:00.000Z',
	reason: 'held for review',
};
const gateContext = {
	commands: ['bun run test'],
	outputExcerpt: 'failed',
	parkedAt: '2026-12-17T00:00:00.000Z',
	reason: 'gate failed',
};
const record = { dependencies: [], id: 'f', passes: false, status: 'waiting_approval', title: 'F' };

describe('the held blocking context', () => {
	test('round-trips beside the gate shape, and only a held one reads as held', () => {
		const held = featureSchema.parse({ ...record, blockingContext: heldContext });
		expect(held.blockingContext).toEqual(heldContext);
		expect(heldForReview(held)?.held.branch).toBe('aidd/run-r1');
		const gate = featureSchema.parse({ ...record, blockingContext: gateContext });
		expect(gate.blockingContext).toEqual(gateContext);
		expect(heldForReview(gate)).toBeUndefined();
		expect(heldForReview(featureSchema.parse(record))).toBeUndefined();
	});
});

describe('the held_for_review stop reason', () => {
	test('is a parked reason, shown as held rather than as a merge to resolve', () => {
		expect(isParkedStopReason('held_for_review')).toBe(true);
		const outcome = classifyWebRun({
			exitCode: 77,
			status: 'waiting_approval',
			stopReason: 'held_for_review',
		});
		expect(outcome.label).toBe('Held for review');
		expect(outcome.tone).toBe('amber');
	});
});

describe('the run ledger read for held pins, and the landing ledger', () => {
	test('reads only whole held pins, skipping torn and other lines', async () => {
		const projectDir = await testTempDir('aidd-held-runs-');
		await mkdir(join(projectDir, '.aidd'), { recursive: true });
		const pin = {
			base: 'b',
			branch: 'aidd/run-r1',
			dir: 'D:/wt',
			guarded: ['x.md'],
			head: 'h',
			runId: 'r1',
		};
		const lines = [
			{ runId: 'r0', worktree: { ...pin, mergeStatus: 'merged', runId: 'r0' } },
			{ runId: 'r1', worktree: { ...pin, mergeStatus: 'held' } },
			{
				runId: 'r2',
				worktree: { ...pin, guarded: 'x.md', mergeStatus: 'held', runId: 'r2' },
			},
		];
		const text = `${lines.map((line) => JSON.stringify(line)).join('\n')}\n{"torn":`;
		await writeFile(join(projectDir, '.aidd', 'runs.jsonl'), text);
		expect(await readHeldRuns(projectDir)).toEqual([pin]);
		expect(await readLandings(projectDir)).toEqual([]);
		const event = {
			at: 'now',
			head: 'h',
			previousTip: 'p',
			ref: 'refs/heads/main',
			runId: 'r1',
		};
		await appendLanding(projectDir, event);
		expect(await readLandings(projectDir)).toEqual([event]);
	});

	test('throws when the run ledger exists but cannot be read', async () => {
		const projectDir = await testTempDir('aidd-held-runs-unreadable-');
		await mkdir(join(projectDir, '.aidd', 'runs.jsonl'), { recursive: true });
		await expect(readHeldRuns(projectDir)).rejects.toThrow();
	});
});

describe('--hold', () => {
	test('needs --worktree and a run that is not an audit', () => {
		const held = parseArgs(['--project-dir', 'D:/p', '--worktree', '--hold']);
		expect(held.worktreeHold).toBe(true);
		expect(() => validateParsedArgs(held)).not.toThrow();
		expect(() => parseArgs(['--project-dir', 'D:/p', '--hold'])).toThrow(
			'--hold requires --worktree',
		);
		expect(() =>
			parseArgs(['--project-dir', 'D:/p', '--worktree', '--hold', '--audit', 'SECURITY']),
		).toThrow('--hold applies to a coding, validate or directive run');
	});

	test('takes the session its later steps join, and the held run a step joins', () => {
		const base = ['--project-dir', 'D:/p', '--worktree', '--hold'];
		const joined = parseArgs([...base, '--hold-session', 's1', '--hold-run', 'run_1']);
		expect(joined).toMatchObject({ worktreeHoldRun: 'run_1', worktreeHoldSession: 's1' });
		expect(() => parseArgs([...base, '--hold-run', 'run_1'])).toThrow(
			'--hold-run requires --hold-session',
		);
		expect(() =>
			parseArgs(['--project-dir', 'D:/p', '--worktree', '--hold-session', 's1']),
		).toThrow('--hold-session requires --hold');
		expect(() =>
			parseArgs([...base, '--hold-session', 's1', '--hold-run', '../escape']),
		).toThrow('--hold-run ../escape is not an id');
		expect(() => parseArgs([...base, '--hold-session', 'a/b'])).toThrow('is not an id');
	});
});
