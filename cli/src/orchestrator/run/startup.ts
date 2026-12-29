import type { ModeContext, ModeHandler } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import { createAuditFreshnessContext, currentGitHead } from 'aidd-shared/metadata/audit-freshness';
import { runRepoDir } from 'aidd-shared/plan/types';
import { randomUUID } from 'node:crypto';

import type { MoveFn, OrchestratorDeps, RunAccumulator } from './types.ts';

import { createModeHandler } from '../../modes/factory.ts';
import { AppVerifier } from './app-verification.ts';
import { captureDirtySourceBaseline } from './dirty-baseline.ts';
import { finalizePreRunCheck } from './pre-run-final-summary.ts';
import { IterationPromptContext } from './prompt-context.ts';
import { handlePromptEncodingGuard } from './prompt-encoding-guard.ts';
import { createRunAccumulator } from './run-accumulator.ts';
import { handlePreRunChecks } from './run-gates.ts';

interface ReadyStartup {
	acc: RunAccumulator;
	context: OrchestratorModeContext;
	kind: 'ready';
	mode: ModeHandler;
	promptContext: IterationPromptContext;
	runStartedAtMs: number;
}

interface OrchestratorModeContext extends ModeContext {
	rootDir: string;
}

interface ReturnedStartup {
	exitCode: number;
	kind: 'return';
}

type OrchestratorStartup = ReadyStartup | ReturnedStartup;

function modeProjectDir(plan: RunPlan): string {
	return plan.mode === 'audit' ? plan.projectDir : runRepoDir(plan);
}

// An audit inspects the execution checkout — the isolated worktree when one is active — and
// persists into canonical metadata. The report's freshness pin must name the revision the audit
// actually inspected, so it is read here, once, before any work runs: whatever main does between
// this moment and persistence must not move the recorded audited pin. Null when the checkout has
// no git history to name.
async function captureInspectedSourceRevision(plan: RunPlan): Promise<null | string> {
	return await currentGitHead(runRepoDir(plan), createAuditFreshnessContext());
}

function runTimeOrigin(plan: RunPlan): number {
	return plan.runStartedAtMs ?? Date.now();
}

/** The context every mode handler of this run is given. */
async function runContext(
	plan: RunPlan,
	deps: OrchestratorDeps,
	runId: string,
): Promise<OrchestratorModeContext> {
	return {
		findingLedgerStore: deps.ledgerStore ?? deps.store,
		// Audit runtime persistence and freshness use canonical metadata; prompt compilation
		// and agent execution below continue to inspect the isolated checkout.
		projectDir: modeProjectDir(plan),
		rootDir: deps.rootDir,
		...(plan.mode === 'audit'
			? { inspectedSourceRevision: await captureInspectedSourceRevision(plan) }
			: {}),
		runId,
		store: deps.store,
		...(deps.featureLeases ? { featureLeases: deps.featureLeases } : {}),
		...(deps.scoringRoots ? { scoringRoots: deps.scoringRoots } : {}),
	};
}

export async function initializeOrchestratorRun(
	plan: RunPlan,
	deps: OrchestratorDeps,
	move: MoveFn,
): Promise<OrchestratorStartup> {
	const preCheckExit = await handlePreRunChecks(plan, deps, move);
	if (preCheckExit !== undefined) {
		await finalizePreRunCheck(deps, plan, preCheckExit);
		return { exitCode: preCheckExit.exitCode, kind: 'return' };
	}

	const runStartedAtMs = runTimeOrigin(plan);
	const acc = createRunAccumulator(deps.runId ?? randomUUID(), runStartedAtMs);
	acc.appVerifier = new AppVerifier({
		mode: plan.mode,
		...(deps.panelUrl === undefined ? {} : { panelUrl: deps.panelUrl }),
		projectDir: plan.projectDir,
		repoDir: runRepoDir(plan),
		runId: acc.runId,
	});
	await captureDirtySourceBaseline(acc, runRepoDir(plan));
	const encodingGuardExit = await handlePromptEncodingGuard(plan, deps, acc, move);
	if (encodingGuardExit !== undefined) {
		return { exitCode: encodingGuardExit, kind: 'return' };
	}

	return {
		acc,
		context: await runContext(plan, deps, acc.runId),
		kind: 'ready',
		mode: createModeHandler(plan),
		promptContext: new IterationPromptContext(
			runRepoDir(plan),
			deps.rootDir,
			acc.appVerifier,
			acc.runId,
			plan.writeAllowlist,
		),
		runStartedAtMs,
	};
}
