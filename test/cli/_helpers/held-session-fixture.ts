// A pipeline session whose steps share one held worktree, each set up and finished by the code a run
// uses. Nothing here starts an agent: a test commits and edits records in the worktree itself.

import type { RunPlan, WorktreePlan } from 'aidd-shared/plan/types';

import type { HoldInput } from '../../../cli/src/orchestrator/run/hold-finalize.ts';
import type { MergeCheck } from '../../../cli/src/orchestrator/run/staged-reference-landing.ts';
import type { WorktreeFinalization } from '../../../cli/src/orchestrator/run/worktree-evidence.ts';
import type { PublicationSeam } from '../../../shared/src/runs/held-publication.ts';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { finalizeJoinedHold } from '../../../cli/src/orchestrator/run/joined-hold.ts';
import { finalizeHeldWorktree } from '../../../cli/src/orchestrator/run/worktree-hold.ts';
import {
	prepareWorktreeRun,
	worktreeOrchestratorDeps,
} from '../../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { FileAiddStore } from '../../../shared/src/metadata/store.ts';
import { readHeldPinFile, writeHeldPinFile } from '../../../shared/src/runs/held-pin-file.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { commitFile, git, initProject } from './held-run-fixture.ts';
import { aidd, put } from './publishing-fixture.ts';

export const SESSION = 'session-1';
export const HOLD = 'run1';
export const COMPLETED_AT = '2026-12-17T10:00:00.000Z';

interface FinishOptions {
	/** It stopped for a person's decision. */
	asks?: boolean;
	guarded?: string[];
	mergeCheck?: MergeCheck;
	seam?: PublicationSeam;
}

export interface Step {
	finish: (exitCode?: number, options?: FinishOptions) => Promise<WorktreeFinalization>;
	plan: RunPlan;
	worktree: WorktreePlan;
}

export interface StepRequest {
	holdRunId?: string;
	/** Null holds the run on its own, outside any session. */
	holdSession?: null | string;
	mode?: RunPlan['mode'];
	plan?: RunPlan;
}

export function record(id: string, status: string, extra: object = {}): string {
	const value = { id, passes: status === 'completed', status, title: id, ...extra };
	return `${JSON.stringify(value, null, '\t')}\n`;
}

export function recordPath(id: string): string {
	return `features/${id}/feature.json`;
}

export async function readRecord(dir: string, id: string): Promise<Record<string, unknown>> {
	const text = await readFile(aidd(dir, recordPath(id)), 'utf8');
	return JSON.parse(text) as Record<string, unknown>;
}

/** A committed project with records `one` and `two` in progress. */
export async function sessionProject(): Promise<string> {
	const projectDir = await initProject(await testTempDir('aidd-held-session-'));
	await put(projectDir, recordPath('one'), record('one', 'in_progress'));
	await put(projectDir, recordPath('two'), record('two', 'in_progress'));
	return projectDir;
}

/** Set up one step of the session; with `holdRunId`, it joins that hold. */
export async function startStep(
	projectDir: string,
	runId: string,
	request: StepRequest = {},
): Promise<Step> {
	const { holdRunId, mode = 'coding' } = request;
	const holdSession = request.holdSession === null ? undefined : (request.holdSession ?? SESSION);
	const plan = request.plan ?? ({ mode, projectDir } as RunPlan);
	const context = await prepareWorktreeRun({
		hold: true,
		holdRunId,
		holdSession,
		launcherManaged: true,
		plan,
		requested: true,
		runId,
		webDataDir: join(projectDir, '..', 'data'),
	});
	const { worktree } = plan;
	if (context === null || worktree === undefined) throw new Error(`${runId} got no worktree`);
	const deps = worktreeOrchestratorDeps(
		plan,
		context,
		new FileAiddStore(projectDir),
		() => Promise.resolve(false),
		() => Promise.resolve(undefined),
	);
	return {
		finish: (exitCode = 0, { asks = false, guarded = [], mergeCheck, seam } = {}) => {
			if (seam === undefined)
				return deps.finalizeWorktree!(exitCode, mergeCheck, guarded, [], asks);
			const { session } = context;
			const input: HoldInput = {
				asks,
				exitCode,
				guarded,
				mergeCheck,
				projectDir,
				seam,
				session,
				worktree,
			};
			if (worktree.joined === undefined) return finalizeHeldWorktree(input);
			return finalizeJoinedHold(input, worktree.joined);
		},
		plan,
		worktree,
	};
}

export async function writeLog(dir: string, name: string, text: string): Promise<void> {
	await put(dir, `iterations/${name}`, text);
}

/** The session's first step: it commits `first.txt`, completes record `one` and holds. */
export async function heldFirstStep(): Promise<{ dir: string; head: string; projectDir: string }> {
	const projectDir = await sessionProject();
	const step = await startStep(projectDir, HOLD);
	const { dir } = step.worktree;
	const head = await commitFile(dir, 'first.txt', 'first\n');
	const stamps = { completedAt: COMPLETED_AT, shippedVersion: '1.2.3' };
	await put(dir, recordPath('one'), record('one', 'completed', stamps));
	await writeLog(dir, '001.log', 'first step\n');
	const result = await step.finish();
	if (result.mergeStatus !== 'held') throw new Error(`not held: ${result.withheldReason}`);
	return { dir, head, projectDir };
}

export function joinStep(
	projectDir: string,
	runId = 'run2',
	request: StepRequest = {},
): Promise<Step> {
	return startStep(projectDir, runId, { holdRunId: HOLD, ...request });
}

export async function pinNow(projectDir: string) {
	const pin = await readHeldPinFile(projectDir, HOLD);
	if (pin === undefined) throw new Error('no pin file');
	return pin;
}

export async function editPin(projectDir: string, change: object): Promise<void> {
	await writeHeldPinFile(projectDir, { ...(await pinNow(projectDir)), ...change });
}

export async function lockedWorktrees(projectDir: string): Promise<number> {
	const list = await git(projectDir, ['worktree', 'list', '--porcelain']);
	return list.split(/\r?\n/).filter((line) => line.startsWith('locked')).length;
}
