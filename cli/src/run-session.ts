import type { RunPlan } from 'aidd-shared/plan/types';

import { EXT_PIPELINE_SESSION_ID_ENV } from 'aidd-shared/metadata/active-runs';
import { isPipelineSessionId } from 'aidd-shared/pipeline/sessionId';

/**
 * Put the pipeline session that started this run on its plan, so the run's active record and ledger
 * line name it. The variable is taken out of the environment: whatever this run starts itself
 * belongs to no session. A value that isn't shaped like a session id is dropped with one warning.
 */
export function claimPipelineSession(plan: RunPlan, env: NodeJS.ProcessEnv = process.env): void {
	const value = env[EXT_PIPELINE_SESSION_ID_ENV];
	delete env[EXT_PIPELINE_SESSION_ID_ENV];
	if (value === undefined || value === '') return;
	if (isPipelineSessionId(value)) plan.pipelineSessionId = value;
	else plan.pipelineSessionDropped = true;
}

/** What the run summary says when the handed-over session id was dropped. The value itself is left
 * out: it came from outside, and nothing vouches for what it holds. */
export function pipelineSessionWarnings(plan: RunPlan): string[] {
	return plan.pipelineSessionDropped === true
		? [
				`ignored ${EXT_PIPELINE_SESSION_ID_ENV}: its value is not a pipeline session id, so this run names no session`,
			]
		: [];
}
