import type { AgentEvent } from 'aidd-shared/backends/types';
import type { BackendName, RunPlan } from 'aidd-shared/plan/types';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { restFromRateLimit } from 'aidd-shared/provider-rest/store';
import { setTimeout as sleep } from 'node:timers/promises';

import type { MoveFn, OrchestratorDeps, RunAccumulator } from './types.ts';

import {
	computeRateLimitSleep,
	extractRateLimitMessage,
	extractRateLimitResetAt,
	type RateLimitSleepDecision,
} from '../../backends/rate-limit.ts';
import { formatArtifactCheck, formatFeatureValidation } from '../formatters.ts';
import { OrchestratorProgressReporter } from '../progress.ts';
import { wallClockDeadlineMs } from './run-ending.ts';
import { emitRunLogLine } from './run-log.ts';
import { hasStopRequested } from './stop-request.ts';
import { weeklyLimitEnding } from './weekly-limit.ts';

export interface PreRunCheckResult {
	exitCode: number;
	stopReason: 'completed' | 'exit_error' | 'stop_requested';
	summary: string;
}

export function buildRateLimitBudgetSummary(baseSummary: string, plan: RunPlan): string {
	const budgetDetail =
		"rate_limit_wait_exceeds_budget: provider reset/backoff would cross the run's " +
		`wall-clock deadline (timeoutSeconds=${plan.outputPolicy.timeoutSeconds}); ending without waiting`;
	return `${baseSummary}; ${budgetDetail}`;
}

export async function handlePreRunChecks(
	plan: RunPlan,
	deps: OrchestratorDeps,
	move: MoveFn,
): Promise<PreRunCheckResult | undefined> {
	if (await hasStopRequested(deps.store, plan.stopPolicy)) {
		const summary = 'stop requested before run';
		move({ reason: summary, type: 'stopped' });
		console.log('Stop requested before run.');
		// The same record a stop between iterations leaves: the ledger and the heartbeat read
		// stop_requested as stopped, where 'completed' reported a run that never started as done.
		return {
			exitCode: orchestratorExitCodes.success,
			stopReason: 'stop_requested',
			summary,
		};
	}

	if (plan.checks.features) {
		const result = await deps.store.validateFeatures();
		const formatted = formatFeatureValidation(plan.projectDir, result);
		await emitRunLogLine(deps, formatted);
		const exitCode = result.valid
			? orchestratorExitCodes.success
			: orchestratorExitCodes.validationError;
		const roadmapDetail = result.issues.some((issue) => issue.path === '.aidd/roadmap.json')
			? '; roadmap.json unreadable'
			: '';
		const summary = result.valid
			? `feature validation passed: ${result.total} feature file(s) valid`
			: `feature validation FAILED: ${result.issues.length} contract issue(s); ${result.total} feature file(s) checked${roadmapDetail}`;
		return completePreRunCheck(move, exitCode, summary);
	}

	if (plan.checks.artifacts) {
		const result = await deps.store.checkArtifacts();
		const formatted = `${formatArtifactCheck(plan.projectDir, result)}\n[INFO] Artifact check JSON: ${result.path}`;
		await emitRunLogLine(deps, formatted);
		const exitCode = result.valid
			? orchestratorExitCodes.success
			: orchestratorExitCodes.validationError;
		const summary = result.valid
			? `artifact check passed: ${result.summary.present}/${result.summary.total} present (${result.summary.stale} stale)`
			: `artifact check FAILED: ${result.summary.requiredMissing} required artifact(s) missing (${result.missing.join(', ')}) — see ${result.path}`;
		return completePreRunCheck(move, exitCode, summary);
	}

	return undefined;
}

function completePreRunCheck(move: MoveFn, exitCode: number, summary: string): PreRunCheckResult {
	move({ summary, type: 'complete' });
	return {
		exitCode,
		stopReason: exitCode === orchestratorExitCodes.success ? 'completed' : 'exit_error',
		summary,
	};
}

/** The summary a rate-limited run ends with, or undefined when it should wait and go on. */
export function rateLimitEndSummary(
	baseSummary: string,
	plan: RunPlan,
	rate: RateLimitOutcome,
): string | undefined {
	if (rate.weeklyLimitSummary !== undefined) return `${baseSummary}; ${rate.weeklyLimitSummary}`;
	if (rate.backoffExceedsDeadline) return buildRateLimitBudgetSummary(baseSummary, plan);
	return undefined;
}

export interface RateLimitOutcome {
	backoffExceedsDeadline: boolean;
	stopRequested: boolean;
	/** Set when an hour of nothing but zai's weekly limit ends the run; this is its summary detail. */
	weeklyLimitSummary?: string;
}

export async function handleRateLimit(
	deps: OrchestratorDeps,
	plan: RunPlan,
	events: AgentEvent[],
	controller: AbortController,
	iteration: number,
	runStartedAtMs: number,
	limitedBackend: BackendName | undefined,
	acc: RunAccumulator,
): Promise<RateLimitOutcome> {
	const message = extractRateLimitMessage(events);
	const weeklyLimitSummary = await weeklyLimitEnding(deps, plan, acc, message, limitedBackend);
	if (weeklyLimitSummary !== undefined) {
		console.log(`\n${weeklyLimitSummary}; ending the run.`);
		const stopRequested = await hasStopRequested(deps.store, plan.stopPolicy);
		return { backoffExceedsDeadline: false, stopRequested, weeklyLimitSummary };
	}
	const decision = computeRateLimitSleep(
		message,
		new Date(),
		plan.outputPolicy.rateLimitBufferSeconds,
		plan.outputPolicy.rateLimitBackoffSeconds,
		extractRateLimitResetAt(events),
	);
	await restLimitedBackend(deps, limitedBackend, decision);
	// A backoff that would sleep across the run's wall-clock deadline can never lead to a
	// productive iteration — the next iteration would be killed at spawn. Skip the sleep and
	// tell the caller to end the run as rate-limited instead of burning the wait
	// (observed: a 31-minute rate-limit sleep past the 3h budget, then a doomed 39s iteration).
	if (Date.now() + decision.sleepMs >= wallClockDeadlineMs(plan, runStartedAtMs)) {
		console.log(
			`\nRate limited, but the ${Math.round(decision.sleepMs / 1000)}s backoff crosses the wall-clock deadline; ending the run instead of waiting.`,
		);
		const stopRequested = await hasStopRequested(deps.store, plan.stopPolicy);
		return { backoffExceedsDeadline: true, stopRequested };
	}
	const reasonText =
		decision.reason === 'until_reset' && decision.resetAt
			? `until ${decision.resetAt.toISOString()} + ${plan.outputPolicy.rateLimitBufferSeconds}s buffer`
			: decision.reason === 'passed'
				? 'reset already passed; retrying immediately'
				: `fallback ${plan.outputPolicy.rateLimitBackoffSeconds}s (could not parse reset)`;
	console.log(
		`\nRate limited. Sleeping ${Math.round(decision.sleepMs / 1000)}s (${reasonText}).`,
	);
	if (decision.sleepMs > 0) {
		const waitProgress = new OrchestratorProgressReporter({
			backend: plan.backend,
			iteration,
			iterationStartedAtMs: Date.now(),
			runStartedAtMs,
		});
		waitProgress.start();
		waitProgress.setStage('rate_limit_sleep', { last: reasonText });
		try {
			await sleep(decision.sleepMs, undefined, { signal: controller.signal }).catch(() => {});
		} finally {
			waitProgress.stop();
		}
	}
	const stopRequested = await hasStopRequested(deps.store, plan.stopPolicy);
	return { backoffExceedsDeadline: false, stopRequested };
}

/**
 * A rate limit that reported when it resets rests its backend until then, so other launches move
 * to a substitute instead of hitting the same limit. This run keeps its backend and waits or ends
 * exactly as before: a rest never switches a run that is already going. Failing to write the rest
 * is reported and otherwise ignored, because the run itself does not depend on it.
 */
async function restLimitedBackend(
	deps: OrchestratorDeps,
	backend: BackendName | undefined,
	decision: RateLimitSleepDecision,
): Promise<void> {
	if (backend === undefined || deps.dataDir === undefined) return;
	if (decision.reason !== 'until_reset') return;
	try {
		const rest = await restFromRateLimit(
			deps.dataDir,
			backend,
			new Date(Date.now() + decision.sleepMs),
		);
		if (rest !== undefined) {
			const until = rest.until;
			console.log(`\nProvider rest: ${backend} resting until ${until}.`);
		}
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.warn(`\nProvider rest: could not rest ${backend}: ${message}`);
	}
}
