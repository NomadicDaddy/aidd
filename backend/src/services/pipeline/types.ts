import type { RunLauncher } from 'aidd-shared/contracts/launcher';
import type { RunInitiator } from 'aidd-shared/metadata/active-runs';
import type { LaunchTargetOverrides } from 'aidd-shared/plan/launch-target';

import { isStopNarrative } from 'aidd-shared/pipeline/stepStop';

import type { pipelineSessions, pipelineStepResults, StepFailureKind } from '../../db/schema.ts';
import type { PipelineActiveTopLevelStep, PipelineStepStatus, WebRunStatus } from '../../types.ts';
import type { RunService } from '../runService.ts';
import type { TelemetryInvocationSource } from '../telemetry/types.ts';

export interface LaunchPipelineInput {
	/** Asked with the claimed session's id before anything of it runs. When it throws, the session is
	 * taken back as if it had never been, and the launch fails with that error. */
	beforeStart?: ((sessionId: string) => Promise<void>) | undefined;
	/** The person asked to keep every step's work on one branch for review (sessionHold.ts). */
	hold?: boolean | undefined;
	/**
	 * Who is starting this session, and therefore what every run it spawns records.
	 *
	 * Required, and deliberately not derived from `source`: a Run now on a scheduled recipe task
	 * arrives here with source 'scheduled' and a person standing in front of it. Making the
	 * compiler ask at each call site is the point — a default would pick one answer for every
	 * future launch path, and the wrong pick files somebody's work as aidd's.
	 */
	initiator: RunInitiator;
	/** Who launched the session; recorded on it and on every run it starts. */
	launcher: RunLauncher;
	// Session-level backend/model/effort override chosen at launch time. Wins over
	// per-step config (the visible at-launch choice must not be silently beaten by
	// buried step config); unset fields resolve from step config, then project/global
	// config. Persisted on the session row so resumes keep it.
	launchTarget?: LaunchTargetOverrides | undefined;
	// When true, every step in the session (including nested recipe-ref children) is
	// verified against a `.aidd/`-only write boundary after it completes. Phase 1 of
	// the Project Intake plan: detection via git-porcelain diff; the CLI-level hard
	// guard lands separately.
	metadataOnly?: boolean | undefined;
	parameters?: Record<string, string> | undefined;
	projectDir: string;
	recipeId: string;
	scheduledTaskExecutionId?: string | undefined;
	source?: Extract<TelemetryInvocationSource, 'scheduled' | 'web'> | undefined;
}

export interface ExecutionContext {
	depth: number;
	displayOrder: number;
	/** The session keeps its steps' work on one held branch; nothing of it reaches main. */
	hold?: boolean | undefined;
	/** Carried, not recomputed: `source` cannot tell Run now apart from the timer firing. */
	initiator: RunInitiator;
	invocationId?: string | undefined;
	/** Carried like `initiator`: every step and auto-fix run records the session's launcher. */
	launcher: RunLauncher;
	launchTarget?: LaunchTargetOverrides | undefined;
	lineage: string[];
	metadataOnly?: boolean | undefined;
	/** A recipe-ref this step is nested in runs only when the session has held something. */
	onlyHeld?: boolean | undefined;
	parameters: Record<string, string>;
	// Output summary of the step that ran immediately before this one, at the same recipe level.
	// Recipes chain review -> remediate: the remediation step is a fresh CLI run with no memory of
	// the review, so without this it has to rediscover findings it was told to act on. Forwarded
	// only into steps that opt in with `includePriorStepOutput`.
	priorStepOutput?: { stepName: string; text: string } | undefined;
	projectDir: string;
	scheduledTaskExecutionId?: string | undefined;
	sessionId: string;
	source?: Extract<TelemetryInvocationSource, 'scheduled' | 'web'> | undefined;
}

export interface StepDispatchResult {
	/**
	 * The run's closing assistant message, when the step produced one. Distinct from
	 * outputSummary, which is a raw transcript tail kept for the console: this is the report the
	 * next step is meant to act on, so it is what gets forwarded into a downstream prompt.
	 */
	agentMessage?: string | undefined;
	/**
	 * The step crossed the metadata-only .aidd/ write boundary, or the boundary could not be checked
	 * (stepBoundary.ts). No retry, auto-fix or onFailure: continue moves past it, at any recipe depth.
	 */
	boundaryFailed?: true | undefined;
	errorMessage?: string | undefined;
	exitCode?: number | undefined;
	/** Why a failed step is recorded as skipped (sessionHold.ts settle); `ok` is then true. */
	leftOut?: string | undefined;
	/**
	 * The run failed because it stopped for a person (`stopReason: blocked_needs_user_input` on a
	 * run that did not complete), or it ended a session whose work is held. The step runner does
	 * not retry it or launch its auto-fix.
	 */
	needsPerson?: boolean | undefined;
	/** Why the run left nothing for a later step, when it didn't (noWork.ts). */
	nothingBuilt?: string | undefined;
	/** The session's stop came before the shell command started, so it never ran. */
	notStarted?: true | undefined;
	ok: boolean;
	outputSummary?: string | undefined;
	/**
	 * The terminal status of the run a managed step waited on. A step stopped with its session
	 * records this, not a blanket 'stopped': the run ended at its iteration boundary and may well
	 * have completed its work.
	 */
	runStatus?: undefined | WebRunStatus;
}

export interface StepExecutionResult {
	agentMessage?: string | undefined;
	/** As on StepDispatchResult: a boundary failure, which no onFailure policy continues past. */
	boundaryFailed?: true | undefined;
	errorMessage?: string | undefined;
	nothingBuilt?: string | undefined;
	ok: boolean;
	outputSummary?: string | undefined;
	stopped: boolean;
}

export type PipelineSessionRow = typeof pipelineSessions.$inferSelect;
export type PipelineStepResultRow = typeof pipelineStepResults.$inferSelect;
export type RunRow = NonNullable<Awaited<ReturnType<RunService['getRun']>>>;

export interface PipelineTopLevelProgress {
	activeTopLevelStep: null | PipelineActiveTopLevelStep;
	completedTopLevelSteps: number;
}

// The step status a terminal run leaves behind: its own for completed and stopped, failed otherwise
// (a killed or parked run reads as a failed step).
export function stepStatusForRun(status: WebRunStatus): PipelineStepStatus {
	if (status === 'completed' || status === 'stopped') return status;
	return 'failed';
}

export interface StoppedStepOutcome {
	errorMessage: string | undefined;
	exitCode: number | undefined;
	outputSummary: string | undefined;
	status: PipelineStepStatus;
}

/**
 * What a step records when its session is stopped. A step that waited on a run records what that
 * run did (Session Stop lets it end at its iteration boundary, possibly after finishing its work);
 * a step with no run behind it (a killed shell command, or a stop before dispatch) reads
 * 'stopped'. A write-boundary violation is recorded too, and turns a completed run into a failure.
 * @param dispatch The step's last dispatch result, if it got that far.
 * @param boundaryError The write-boundary violation found after the stop, or null.
 * @returns The fields the step row is completed with.
 */
export function stoppedStepOutcome(
	dispatch: StepDispatchResult | undefined,
	boundaryError: null | string,
): StoppedStepOutcome {
	const runStatus = dispatch?.runStatus;
	if (dispatch === undefined || runStatus === undefined) {
		return {
			errorMessage: boundaryError ?? undefined,
			exitCode: undefined,
			outputSummary: undefined,
			status: 'stopped',
		};
	}
	return ranStepOutcome(dispatch, runStatus, boundaryError);
}

/**
 * A run that ended `killed` while its session stopped was killed by that stop (Stop with force,
 * or a kill), so its step reads `stopped`. Recording it `failed` with the generic 'Run finished
 * with status killed' put a red Failed step under a neutral Stopped session for one operator
 * action. A real error message the run left is kept. A write-boundary violation still fails the
 * step, as it fails a completed one. Outside a stop, a killed run stays a failed step
 * (stepStatusForRun), since that kill was not the operator's.
 * @param run The step's last dispatch result.
 * @param runStatus The terminal status of the run the step waited on.
 * @param boundaryError The write-boundary violation found after the stop, or null.
 * @returns The fields the step row is completed with.
 */
function ranStepOutcome(
	run: StepDispatchResult,
	runStatus: WebRunStatus,
	boundaryError: null | string,
): StoppedStepOutcome {
	return {
		errorMessage: stoppedRunError(run.errorMessage, runStatus, boundaryError),
		exitCode: run.exitCode,
		outputSummary: run.outputSummary,
		status: stoppedRunStepStatus(runStatus, boundaryError),
	};
}

/**
 * The step status: a stop's kill reads stopped, and a boundary violation fails a finished run.
 * @param runStatus The terminal status of the run the step waited on.
 * @param boundaryError The write-boundary violation found after the stop, or null.
 * @returns The status the step row is completed with.
 */
function stoppedRunStepStatus(
	runStatus: WebRunStatus,
	boundaryError: null | string,
): PipelineStepStatus {
	const killedByStop = runStatus === 'killed';
	const status = killedByStop ? 'stopped' : stepStatusForRun(runStatus);
	if (boundaryError === null) return status;
	return status === 'completed' || killedByStop ? 'failed' : status;
}

/**
 * The run's own error, without the stop's generic narrative, joined with any boundary error.
 * @param runError The error the run's dispatch reported, if any.
 * @param runStatus The terminal status of the run the step waited on.
 * @param boundaryError The write-boundary violation found after the stop, or null.
 * @returns The step row's error message, or undefined when there is none.
 */
function stoppedRunError(
	runError: string | undefined,
	runStatus: WebRunStatus,
	boundaryError: null | string,
): string | undefined {
	const stopNarrative = runStatus === 'killed' && isStopNarrative(runError ?? null);
	const errors = [stopNarrative ? undefined : runError, boundaryError].filter(
		(error): error is string => typeof error === 'string' && error !== '',
	);
	return errors.length > 0 ? errors.join('; ') : undefined;
}

export const managedStepTypes = new Set(['aidd-cli', 'skill']);
export const maxRecipeDepth = 5;

// Outcome of inspecting a 'running'/'queued' pipeline_sessions row at startup. Returned
// by SessionLifecycle.classifyForResume() and consumed by LaunchService.resumeSession()
// so the orchestration loop can pick up where it left off without re-doing work that
// has already been persisted (and without abandoning detached managed-step runs that
// are still alive thanks to the run heartbeat infrastructure).
interface ResumeStepBase {
	// Pre-existing pipeline_step_results.id for the step that was running at shutdown.
	// Nested recipe frames retain their own wrapper row, so recovery can unwind the
	// persisted execution tree without inserting duplicate steps.
	resultId: string;
	runId: null | string;
	sequenceNumber: number;
	startedAt: null | number;
	stepIndex: number;
	stepType: string;
}

export interface ResumeLeafStep extends ResumeStepBase {
	// 're-attach' = step was a managed run (aidd-cli/skill) whose run row
	// still has a non-terminal status (or is terminal and will be picked up on the
	// next poll). The resume path awaits the runId via RunWaiter, then continues.
	// 'fail' = step cannot survive web restart (shell command, hook, or a managed
	// run whose row disappeared). Resume marks the step failed and applies the
	// step's onFailure policy.
	action: 'fail' | 're-attach';
	failReason?: string;
	/** A 'fail' that is a write-boundary failure, persisted with the row's failure_kind. */
	failureKind?: StepFailureKind;
}

export interface ResumeRecipeRefStep extends ResumeStepBase {
	action: 'resume-recipe';
	// Active direct child, if one existed at shutdown. A recipe-ref may instead have
	// completed children and be between child steps; childStartSequenceNumber resumes
	// from the first child sequence not already persisted.
	child?: ResumeInFlightStep;
	childStartSequenceNumber: number;
	previousChildResult?: {
		errorMessage?: string;
		failureKind?: StepFailureKind;
		sequenceNumber: number;
		status: PipelineStepStatus;
	};
}

export type ResumeInFlightStep = ResumeLeafStep | ResumeRecipeRefStep;

export interface ResumeResolution {
	/**
	 * The last terminal top-level step failed at the write boundary, and the session was interrupted
	 * before it ended. Resume ends the session failed instead of starting the next step.
	 */
	boundaryFailure?: { errorMessage?: string };
	displayOrder: number;
	inFlightStep?: ResumeInFlightStep;
	// 1-based sequence number to begin/continue executeRecipeSteps from. If an
	// in-flight step is present, this is its sequenceNumber and the executor handles
	// it via the in-flight path before continuing. Otherwise it is the next index.
	startSequenceNumber: number;
}
