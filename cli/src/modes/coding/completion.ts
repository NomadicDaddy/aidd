import type { AiddStore } from 'aidd-shared/metadata/store';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';

import { readFeatureIfPresent } from 'aidd-shared/metadata/store/read-optional';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import { featureStatusAtSelection, recordVerificationSelfPark } from './self-park.ts';
import {
	detectBlockedVerificationAdmission,
	isDeclaredPark,
	parkBlockedVerificationFeature,
	recordOwesLiveVerification,
} from './verification.ts';

export type CompletionOutcome =
	'completed_after_backend_abort' | 'completed_after_backend_idle' | 'completed';

export interface CompletionEvaluation {
	/** Why a completion claim was rejected, when one was made and not honored. */
	completionMarkerIgnored: string | undefined;
	completionOutcome: CompletionOutcome | undefined;
	/** The agent declared a park with a reason, on a record whose spec holds it, and made no commit. */
	declaredPark: boolean;
	selectedFeatureId: string | undefined;
	/** Why the agent parked the record itself, as the run summary says it. */
	selfParkCause: string | undefined;
	shouldComplete: boolean;
	/** The selected feature ended the iteration parked: rejected from a false completion claim (as
	 * blocked), or parked by the agent itself (as blocked, or as waiting_approval for a decision).
	 * Either way the iteration produced a correct outcome, not nothing. */
	verificationBlockedParked: boolean;
}

/**
 * Decide what an iteration's AIDD_RESULT marker (or its absence) actually means for the selected
 * feature: an honored completion, a rejected claim, a verification-blocked park, or none of those.
 *
 * A park the agent makes itself has no marker shape, so it is recognized from the feature's on-disk
 * state, and its prose says why. A park the record's own spec requires is declared with a parked
 * marker, because state alone cannot tell it from an agent that did nothing.
 */
export async function evaluateFeatureCompletion(
	store: AiddStore,
	result: AgentRunResult,
): Promise<CompletionEvaluation> {
	const selectedFeatureId =
		result.selectedWork?.kind === 'feature' ? result.selectedWork.id : undefined;
	const structuredFeatureId =
		typeof result.structuredResult?.featureId === 'string'
			? result.structuredResult.featureId
			: undefined;
	const completionMarkerMatches =
		selectedFeatureId !== undefined &&
		structuredFeatureId === selectedFeatureId &&
		result.structuredResult?.status === 'completed' &&
		result.structuredResult?.passes === true;
	const idleAfterCompletion = result.exitCode === orchestratorExitCodes.idleTimeout;
	const abortedAfterCompletion = result.exitCode === orchestratorExitCodes.aborted;
	const reportedCompletion =
		completionMarkerMatches &&
		(result.exitCode === orchestratorExitCodes.success ||
			idleAfterCompletion ||
			abortedAfterCompletion);

	const base: CompletionEvaluation = {
		completionMarkerIgnored: undefined,
		completionOutcome: undefined,
		declaredPark: false,
		selectedFeatureId,
		selfParkCause: undefined,
		shouldComplete: false,
		verificationBlockedParked: false,
	};

	if (reportedCompletion && selectedFeatureId !== undefined) {
		const rejected = await rejectUnverifiedClaim(store, result, selectedFeatureId);
		if (rejected) return { ...base, ...rejected };
		const feature = await readFeatureIfPresent(store, selectedFeatureId);
		// The record this claim would be checked against is gone, so the claim is unverifiable —
		// not false, but not to be taken on trust either. Ignoring the marker lets the iteration
		// finalize normally (totals, artifacts, ledger) instead of throwing out of finalization.
		if (feature === undefined) {
			return {
				...base,
				completionMarkerIgnored: `${vanishedFeatureNote(selectedFeatureId)}, so the completion claim could not be verified`,
			};
		}
		if (feature.status !== 'completed' || feature.passes !== true) {
			// The marker says completed and the record says parked: the record wins, and it still needs
			// the context its status requires.
			const selfParkCause = await recordVerificationSelfPark(
				store,
				selectedFeatureId,
				featureStatusAtSelection(result.selectedWork),
				result.events,
			);
			return {
				...base,
				completionMarkerIgnored:
					selfParkCause === undefined
						? 'selected feature metadata was not updated before AIDD_RESULT'
						: `completion claimed for a record the agent parked (${selfParkCause})`,
				selfParkCause,
				verificationBlockedParked: selfParkCause !== undefined,
			};
		}
		return {
			...base,
			completionOutcome: idleAfterCompletion
				? 'completed_after_backend_idle'
				: abortedAfterCompletion
					? 'completed_after_backend_abort'
					: 'completed',
			shouldComplete: true,
		};
	}

	if (
		structuredFeatureId !== undefined &&
		selectedFeatureId !== undefined &&
		structuredFeatureId !== selectedFeatureId
	) {
		return {
			...base,
			completionMarkerIgnored: 'completed feature did not match selected feature',
		};
	}

	if (selectedFeatureId !== undefined) {
		// No completion was claimed. If this iteration moved the selected feature into
		// blocked or waiting_approval, the agent parked it — a correct outcome, not the "backend
		// produced nothing" case missing_aidd_result exists to catch.
		const selfParkCause = await recordVerificationSelfPark(
			store,
			selectedFeatureId,
			featureStatusAtSelection(result.selectedWork),
			result.events,
		);
		return {
			...base,
			declaredPark:
				selfParkCause === undefined &&
				(await isDeclaredPark(store, selectedFeatureId, result)),
			selfParkCause,
			verificationBlockedParked: selfParkCause !== undefined,
		};
	}

	return base;
}

/**
 * "Could not verify" is "not done": a completed/passes:true claim whose own prose admits the
 * feature's live verification was blocked or skipped is rejected and the feature parked as blocked,
 * never counted as a completion.
 *
 * Not where the record waits for a person's decision. The claim is false there too, but the record
 * already says so, and blocked would file the question away as a check somebody still has to run.
 */
async function rejectUnverifiedClaim(
	store: AiddStore,
	result: AgentRunResult,
	featureId: string,
): Promise<
	Pick<CompletionEvaluation, 'completionMarkerIgnored' | 'verificationBlockedParked'> | undefined
> {
	const admission = detectBlockedVerificationAdmission(result.events);
	if (!admission) return undefined;
	if (!(await recordOwesLiveVerification(store, featureId, result.selectedWork))) {
		return undefined;
	}
	const feature = await readFeatureIfPresent(store, featureId);
	if (feature?.status === 'waiting_approval') return undefined;
	const parked = await parkBlockedVerificationFeature(store, featureId, admission);
	const blocked = `completion claimed passes:true while live verification was reported blocked or skipped ("${admission.phrase}")`;
	return {
		completionMarkerIgnored: parked
			? `${blocked}; feature parked as blocked`
			: `${blocked}; ${vanishedFeatureNote(featureId)} so it could not be parked`,
		verificationBlockedParked: parked,
	};
}

/** Shared wording for the mid-iteration deletion case: a concurrent run against the same worktree
 * (a consolidation directive, an operator prune) can remove the selected feature's record while
 * this iteration is still running. */
function vanishedFeatureNote(featureId: string): string {
	return `feature record '${featureId}' no longer exists on disk (removed during the iteration)`;
}
