import type { AgentEvent } from 'aidd-shared/backends/types';
import type { AiddStore } from 'aidd-shared/metadata/store';
import type { SelectedWork } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import { readFeatureIfPresent } from 'aidd-shared/metadata/store/read-optional';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import type { FeatureCompletionSnapshot } from './feature-completion-snapshot.ts';
import type { FinalizeIterationResult, MoveFn, OrchestratorDeps, RunAccumulator } from './types.ts';

import { type createModeHandler } from '../../modes/factory.ts';
import { writeRunSummary } from './artifacts.ts';
import { auditSessionFailureAbsorbed } from './audit-session-absorption.ts';
import { buildFeatureBlockingContext } from './blocking-context.ts';
import { determineRunContinuation } from './continuation.ts';
import { featureRecoveryTarget } from './feature-scope.ts';
import { endRunIfIterationGuardTripped } from './post-iteration-guards.ts';
import { handleRateLimit, rateLimitEndSummary } from './run-gates.ts';
import { pushScenarioCatalogRestorations } from './scenario-catalog-guard.ts';

export type PostIterationOutcome =
	| {
			carryoverNote?: string;
			consecutiveAborts: number;
			consecutiveContinuableInterruptions: number;
			consecutiveFlails: number;
			flailNudgeGrants: number;
			iteration: number;
			kind: 'continue';
	  }
	| { exitCode: number; kind: 'return' };

export async function handlePostIteration(input: {
	acc: RunAccumulator;
	consecutiveAborts: number;
	consecutiveContinuableInterruptions: number;
	consecutiveFlails: number;
	context: {
		projectDir: string;
		rootDir: string;
		scoringRoots?: readonly string[];
		store: AiddStore;
	};
	controller: AbortController;
	deps: OrchestratorDeps;
	events: AgentEvent[];
	exitCode: number;
	/** The iteration-start feature inventory, forwarded to the leased-feature deletion guard so it
	 * can prove a record disappeared instead of inferring it from absence. */
	featureSnapshotBefore: FeatureCompletionSnapshot;
	finalize: FinalizeIterationResult;
	flailNudgeGrants: number;
	iteration: number;
	mode: ReturnType<typeof createModeHandler>;
	move: MoveFn;
	plan: RunPlan;
	runStartedAtMs: number;
	stopRequestedAfterRun: boolean;
	wallClockTimedOut: boolean;
	work: SelectedWork;
}): Promise<PostIterationOutcome> {
	const {
		acc,
		context,
		controller,
		deps,
		events,
		exitCode,
		featureSnapshotBefore,
		finalize,
		iteration,
		mode,
		move,
		plan,
		runStartedAtMs,
		stopRequestedAfterRun,
		wallClockTimedOut,
		work,
	} = input;
	let {
		consecutiveAborts,
		consecutiveContinuableInterruptions,
		consecutiveFlails,
		flailNudgeGrants,
	} = input;

	// Guards that end only the iteration leave their correction here; it rides into the next
	// prompt alongside the flailing nudge rather than competing with it for the single slot.
	const drainCarryoverNotes = (flailNote?: string): { carryoverNote?: string } => {
		const notes = [flailNote, ...acc.pendingCarryoverNotes].filter(
			(note): note is string => typeof note === 'string' && note.length > 0,
		);
		acc.pendingCarryoverNotes.length = 0;
		return notes.length > 0 ? { carryoverNote: notes.join('\n\n') } : {};
	};

	// Before any guard below can end the run: a dropped scenario must not outlive it unrestored.
	await pushScenarioCatalogRestorations(acc, deps, featureSnapshotBefore.scenarioCatalog);
	const guardExit = await endRunIfIterationGuardTripped({
		acc,
		deps,
		featureSnapshotBefore,
		finalize,
		move,
		plan,
		wallClockTimedOut:
			wallClockTimedOut &&
			(plan.mode !== 'interview' || finalize.modeResult.fatal === undefined),
		work,
	});
	if (guardExit !== undefined) return { exitCode: guardExit, kind: 'return' };

	if (exitCode === orchestratorExitCodes.rateLimited && finalize.modeResult.fatal === undefined) {
		const rate = await handleRateLimit(
			deps,
			plan,
			events,
			controller,
			iteration,
			runStartedAtMs,
			plan.backend,
			acc,
		);
		if (rate.stopRequested) {
			move({ reason: 'stop requested during rate-limit wait', type: 'stopped' });
			const stoppedExit = await writeRunSummary(
				deps,
				plan,
				acc,
				'stop_requested',
				orchestratorExitCodes.success,
				finalize.displayedSummary,
			);
			return { exitCode: stoppedExit, kind: 'return' };
		}
		const summary = rateLimitEndSummary(finalize.displayedSummary, plan, rate);
		if (summary !== undefined) {
			move({ summary, type: 'complete' });
			const rateLimitedExit = await writeRunSummary(
				deps,
				plan,
				acc,
				'exit_error',
				orchestratorExitCodes.rateLimited,
				summary,
			);
			return { exitCode: rateLimitedExit, kind: 'return' };
		}
		return {
			consecutiveAborts,
			consecutiveContinuableInterruptions: 0,
			consecutiveFlails,
			flailNudgeGrants,
			iteration,
			kind: 'continue',
			...drainCarryoverNotes(),
		};
	}
	// Only an unbroken run of weekly-limit iterations counts toward its hour.
	delete acc.weeklyLimitSinceMs;

	// A mode that has declared the run unrecoverable ends it here with its chosen
	// classification — bypassing the continuation gate, which would otherwise loop a
	// clean-exit-but-incomplete iteration until max iterations and record success.
	if (finalize.modeResult.fatal !== undefined) {
		const fatal = finalize.modeResult.fatal;
		move({ summary: finalize.displayedSummary, type: 'complete' });
		const fatalExit = await writeRunSummary(
			deps,
			plan,
			acc,
			fatal.stopReason ?? 'exit_error',
			fatal.exitCode,
			finalize.displayedSummary,
		);
		return { exitCode: fatalExit, kind: 'return' };
	}

	const completed = await mode.isComplete(context, finalize.modeResult);
	const continuation = determineRunContinuation({
		auditSessionFailureAbsorbed: auditSessionFailureAbsorbed({
			events,
			modeResult: finalize.modeResult,
			plan,
			recordedExitCode: finalize.recordedExitCode,
		}),
		backendExitCode: exitCode,
		completed,
		completedAfterBackendInterruption: finalize.completedAfterBackendInterruption,
		completedFeatureCount: acc.completedFeatures.size,
		completedResultFeature: finalize.completedResultFeature,
		consecutiveAborts,
		consecutiveContinuableInterruptions,
		consecutiveFlails,
		details: finalize.details,
		displayedSummary: finalize.displayedSummary,
		exitCode: finalize.recordedExitCode,
		flailNudgeGrants,
		plan,
		recoveredActiveVerification: finalize.recoveredActiveVerification,
		stopRequestedAfterRun,
		unsuccessfulEnding: finalize.modeResult.unsuccessfulEnding,
	});
	if (continuation.kind === 'continue') {
		consecutiveAborts = continuation.consecutiveAborts;
		consecutiveFlails = continuation.consecutiveFlails;
		let nextIteration = iteration;
		if (continuation.reason === 'continuable_backend_interruption') {
			consecutiveContinuableInterruptions++;
		} else if (continuation.reason === 'flailing_nudge') {
			// A corrective retry is not productive work, so the nudge iteration is not charged
			// against --max-iterations. Otherwise the "warn first, kill second" design collapses to
			// "first trip kills" for every single-iteration run — which is every pipeline skill step
			// (managedStepHandler launches them with maxIterations 1) — and the agent never sees the
			// note the guardrail exists to deliver. maxFlailNudgeGrants bounds it instead.
			consecutiveContinuableInterruptions = 0;
			flailNudgeGrants++;
		} else {
			consecutiveContinuableInterruptions = 0;
			nextIteration++;
		}
		return {
			consecutiveAborts,
			consecutiveContinuableInterruptions,
			consecutiveFlails,
			flailNudgeGrants,
			iteration: nextIteration,
			kind: 'continue',
			...drainCarryoverNotes(
				continuation.reason === 'flailing_nudge' ? continuation.carryoverNote : undefined,
			),
		};
	}
	// Flailing stop: the run gave up after repeated non-productive iterations. Park the selected
	// feature as blocked (kind flailing, mirroring the active-verification recovery idiom) so the outcome
	// is a clean "needs a human glance", not a silent failure leaving the feature stuck in_progress.
	if (continuation.stopReason === 'flailing') {
		const recoveredFeatureId = featureRecoveryTarget(work);
		if (recoveredFeatureId !== undefined) {
			// `undefined` = deleted mid-iteration by a concurrent run; nothing left to park.
			const feature = await readFeatureIfPresent(deps.store, recoveredFeatureId);
			if (
				feature !== undefined &&
				(feature.status !== 'completed' || feature.passes !== true)
			) {
				const parkedAt = new Date().toISOString();
				await deps.store.writeFeature({
					...feature,
					blockingContext: buildFeatureBlockingContext(
						finalize.details,
						'flailing',
						parkedAt,
						'flailing',
					),
					passes: false,
					status: 'blocked',
					updatedAt: parkedAt,
				});
			}
		}
	}
	if (continuation.move === 'stopped') {
		move({ reason: continuation.stoppedReason ?? '', type: 'stopped' });
	} else {
		move({ summary: continuation.summary, type: 'complete' });
	}
	const finalExit = await writeRunSummary(
		deps,
		plan,
		acc,
		continuation.stopReason,
		continuation.exitCode,
		continuation.summary,
	);
	return { exitCode: finalExit, kind: 'return' };
}
