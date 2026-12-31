import type { WriteGuardSnapshot } from 'aidd-shared/pipeline/writeAllowlist';

import type { RecipeConfigValue, RecipeStepDefinition } from '../../types.ts';
import type { AutoFixRunner } from './autoFixRunner.ts';
import type { HoldCatalog } from './heldStep.ts';
import type { HookRunner } from './hookRunner.ts';
import type { SessionLifecycle } from './sessionLifecycle.ts';
import type { StepDispatcher } from './stepDispatcher.ts';
import type { ExecutionContext, StepDispatchResult, StepExecutionResult } from './types.ts';

import { heldBaseParameter } from './heldBase.ts';
import { holdMismatch } from './heldStep.ts';
import { stringifyError, substituteConfig } from './helpers.ts';
import { settleFailure } from './sessionHold.ts';
import { runAttempts } from './stepAttempts.ts';
import {
	BOUNDARY_PENDING,
	type HookBoundaryOutcome,
	openBoundary,
	rethrowHook,
	runGuardedHook,
	stepGuard,
	withBoundaryError,
	WRITE_BOUNDARY,
} from './stepBoundary.ts';
import { stepParameters } from './stepParameters.ts';

export interface StepRunnerDeps {
	autoFix: AutoFixRunner;
	/** Where a held session looks up what a step would really run. */
	catalog: Pick<HoldCatalog, 'findSkill'>;
	dispatcher: StepDispatcher;
	hooks: HookRunner;
	lifecycle: SessionLifecycle;
	stopFlags: Set<string>;
}

type StepGuard = ReturnType<typeof stepGuard>;

// One step's identity, shared by the helpers below.
interface StepFrame {
	context: ExecutionContext;
	deps: StepRunnerDeps;
	resultId: string;
	sequenceNumber: number;
	step: RecipeStepDefinition;
}

function hookInput(
	frame: StepFrame,
	phase: 'post-hook' | 'pre-hook',
	hookJson: Record<string, RecipeConfigValue>,
): Parameters<HookRunner['run']>[0] {
	return {
		context: frame.context,
		hookConfig: substituteConfig(hookJson, stepParameters(frame.context)),
		parentStepResultId: frame.resultId,
		phase,
		sequenceNumber: frame.sequenceNumber,
		stepDefinitionId: frame.step.id,
		stepName: `${frame.step.name} ${phase}`,
	};
}

// A guarded hook marks its step row 'boundary-pending' until its check has passed, so a restart
// anywhere in between, even after the hook's own row has finished, fails the step as unverified. A
// failed check is recorded with the step's terminal result instead. With no row to mark, the row
// already carries a known failure, which the hook must neither replace nor clear.
async function checkedHook(
	frame: StepFrame,
	markRowId: string | undefined,
	input: Parameters<HookRunner['run']>[0],
	guard: 'fresh' | undefined | WriteGuardSnapshot,
): Promise<HookBoundaryOutcome> {
	const { lifecycle } = frame.deps;
	const marks = guard !== undefined && markRowId !== undefined;
	if (marks) await lifecycle.setStepFailureKind(markRowId, BOUNDARY_PENDING);
	const outcome = await runGuardedHook(frame.deps.hooks, input, guard);
	if (marks && outcome.boundaryError === null)
		await lifecycle.setStepFailureKind(markRowId, null);
	return outcome;
}

// A step refused before its dispatch, at the write boundary or by the session's hold: its row is
// failed with the boundary marker and nothing is dispatched, whatever onFailure says.
async function failBeforeDispatch(
	frame: StepFrame,
	errorMessage: string,
): Promise<StepExecutionResult> {
	const now = Date.now();
	await frame.deps.lifecycle.completeStep({
		completedAt: now,
		errorMessage,
		failureKind: WRITE_BOUNDARY,
		resultId: frame.resultId,
		startedAt: now,
		status: 'failed',
	});
	return { boundaryFailed: true, errorMessage, ok: false, stopped: false };
}

type StepStart = { config: Record<string, RecipeConfigValue> } | { refused: StepExecutionResult };

// The step's config, when it may start in this session. Otherwise the step fails before its hooks
// and its dispatch, and the session ends there whatever onFailure says.
async function startStep(frame: StepFrame): Promise<StepStart> {
	const { context, deps, step } = frame;
	let reason: string | undefined;
	try {
		const parameters = {
			...stepParameters(context),
			...(await heldBaseParameter(context, step)),
		};
		const config = substituteConfig(step.configJson, parameters);
		reason = await holdMismatch(context.hold === true, step, config, deps.catalog);
		if (reason === undefined) return { config };
	} catch (err) {
		reason = stringifyError(err);
	}
	const failure = { errorMessage: reason, ok: false };
	const settled = await settleFailure(deps.lifecycle, context, failure);
	return { refused: await failBeforeDispatch(frame, settled.errorMessage) };
}

// Null when the pre-hook passed. A hook that threw is rethrown, as before, once any boundary
// failure it caused is on record.
async function settlePreHook(
	frame: StepFrame,
	outcome: HookBoundaryOutcome,
): Promise<null | StepExecutionResult> {
	const failed =
		outcome.boundaryError === null
			? null
			: await failBeforeDispatch(frame, outcome.boundaryError);
	rethrowHook(outcome);
	return failed;
}

// The dispatch of a guarded leaf is measured from after its pre-hook passed, so the dispatch and
// each hook are checked against snapshots of their own phase.
async function dispatchBaseline(
	frame: StepFrame,
	guard: StepGuard,
	unused: undefined | WriteGuardSnapshot,
): Promise<{ refusal: string } | { snapshot: null | WriteGuardSnapshot }> {
	if (guard !== 'dispatch') return { snapshot: null };
	return unused ? { snapshot: unused } : openBoundary(frame.context.projectDir);
}

function stepResult(step: RecipeStepDefinition, dispatch: StepDispatchResult): StepExecutionResult {
	const boundaryFailed = dispatch.boundaryFailed === true;
	return {
		agentMessage: dispatch.agentMessage,
		...(boundaryFailed ? { boundaryFailed: true } : {}),
		errorMessage: dispatch.errorMessage,
		...(dispatch.ok ? { nothingBuilt: dispatch.nothingBuilt } : {}),
		ok: dispatch.ok || (!boundaryFailed && (step.onFailure ?? 'stop') === 'continue'),
		outputSummary: dispatch.outputSummary,
		stopped: false,
	};
}

function finishedStatus(dispatch: StepDispatchResult): 'completed' | 'failed' | 'skipped' {
	if (!dispatch.ok) return 'failed';
	return dispatch.leftOut === undefined ? 'completed' : 'skipped';
}

// The post-hook runs and is checked before the attempt row is terminalized, so a restart can never
// find the row finished while its post-hook check is still owed.
async function finishStep(
	frame: StepFrame,
	guard: StepGuard,
	ran: { dispatch: StepDispatchResult; row: { id: string }; startedAt: number },
): Promise<StepExecutionResult> {
	const { postHookJson } = frame.step;
	const post: HookBoundaryOutcome = postHookJson
		? await checkedHook(
				frame,
				ran.dispatch.boundaryFailed === true ? undefined : ran.row.id,
				hookInput(frame, 'post-hook', postHookJson),
				guard === 'none' ? undefined : 'fresh',
			)
		: { boundaryError: null };
	const dispatch =
		post.boundaryError === null
			? ran.dispatch
			: withBoundaryError(ran.dispatch, post.boundaryError);
	await frame.deps.lifecycle.completeStep({
		completedAt: Date.now(),
		errorMessage: dispatch.errorMessage,
		exitCode: dispatch.exitCode,
		...(dispatch.boundaryFailed === true ? { failureKind: WRITE_BOUNDARY } : {}),
		outputSummary: dispatch.leftOut ?? dispatch.outputSummary,
		resultId: ran.row.id,
		startedAt: ran.startedAt,
		status: finishedStatus(dispatch),
	});
	rethrowHook(post);
	return stepResult(frame.step, dispatch);
}

/**
 * Runs a single step end-to-end: pre-hook, dispatch with retry and auto-fix, post-hook, then the
 * attempt row's terminal state. In a metadata-only session each of those phases is checked against
 * the .aidd/ write boundary (stepBoundary.ts), and a boundary failure ends the step failed, with
 * no retry, no auto-fix, and no onFailure: continue past it.
 * @param deps - The step runner's collaborators.
 * @param step - The step definition.
 * @param context - The execution context at the step's recipe depth.
 * @param sequenceNumber - The step's 1-based sequence number in its recipe.
 * @param parentStepResultId - The wrapper row of a nested recipe, if any.
 * @returns The step's result under its onFailure policy.
 */
export async function executeStep(
	deps: StepRunnerDeps,
	step: RecipeStepDefinition,
	context: ExecutionContext,
	sequenceNumber: number,
	parentStepResultId?: string,
): Promise<StepExecutionResult> {
	const row = await deps.lifecycle.createStepResult({
		attemptKind: 'ordinary',
		attemptNumber: 1,
		context,
		parentStepResultId,
		phase: 'step',
		sequenceNumber,
		stepDefinitionId: step.id,
		stepName: step.name,
		stepType: step.stepType,
	});
	await deps.lifecycle.progress.publishActive(row.id);
	const frame: StepFrame = { context, deps, resultId: row.id, sequenceNumber, step };
	const start = await startStep(frame);
	if ('refused' in start) return start.refused;
	const guard = stepGuard(context, step);
	// A tree that can't be snapshotted (not git, or a link out of .aidd/) is refused before anything
	// runs, rather than running unguarded.
	const opened = guard === 'none' ? undefined : await openBoundary(context.projectDir);
	if (opened && 'refusal' in opened) return failBeforeDispatch(frame, opened.refusal);
	const preHook = step.preHookJson;
	const preFailed = preHook
		? await settlePreHook(
				frame,
				await checkedHook(
					frame,
					row.id,
					hookInput(frame, 'pre-hook', preHook),
					opened?.snapshot,
				),
			)
		: null;
	if (preFailed) return preFailed;
	const baseline = await dispatchBaseline(frame, guard, preHook ? undefined : opened?.snapshot);
	if ('refusal' in baseline) return failBeforeDispatch(frame, baseline.refusal);
	const outcome = await runAttempts(deps, {
		baseline: baseline.snapshot,
		config: start.config,
		context,
		firstRow: row,
		parentStepResultId,
		sequenceNumber,
		step,
	});
	return outcome.kind === 'stopped' ? outcome.result : finishStep(frame, guard, outcome);
}
