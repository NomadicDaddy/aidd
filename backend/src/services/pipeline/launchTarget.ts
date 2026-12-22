import type { RunLauncher } from 'aidd-shared/contracts/launcher';
import type { LaunchTargetOverrides } from 'aidd-shared/plan/launch-target';

import { derivedLauncher, storedLauncher } from 'aidd-shared/contracts/launcher';
import { normalizeBackendName } from 'aidd-shared/plan/types';

import type { PipelineSessionRow } from './types.ts';

/**
 * Collapse an all-empty override object to undefined so "no override" has one
 * representation everywhere (context checks, row persistence, step handlers).
 *
 * @param target Raw override object from a route/session, possibly empty.
 * @returns The trimmed override, or undefined when nothing is overridden.
 */
export function normalizeLaunchTarget(
	target: LaunchTargetOverrides | undefined,
): LaunchTargetOverrides | undefined {
	if (!target) return undefined;
	const normalized: LaunchTargetOverrides = {};
	if (target.backend !== undefined) normalized.backend = target.backend;
	if (target.model !== undefined && target.model !== '') normalized.model = target.model;
	if (target.reasoningEffort !== undefined && target.reasoningEffort !== '') {
		normalized.reasoningEffort = target.reasoningEffort;
	}
	return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * Rehydrate the session-level launch override persisted on a pipeline_sessions row
 * (launch_backend/launch_model/launch_reasoning_effort) for the resume path.
 *
 * @param session The persisted session row being resumed.
 * @returns The override to place on the resumed ExecutionContext, or undefined.
 */
function launchTargetFromSessionRow(
	session: PipelineSessionRow,
): LaunchTargetOverrides | undefined {
	return normalizeLaunchTarget({
		backend: normalizeBackendName(session.launchBackend ?? ''),
		model: session.launchModel ?? undefined,
		reasoningEffort: session.launchReasoningEffort ?? undefined,
	});
}

/**
 * What a resumed session launches its next steps with, read back off its row: the launch override,
 * and the launcher. A session from before the launcher columns has none, so its new steps record
 * one derived from the session; the row itself stays as it was recorded, reading "no launcher
 * recorded".
 * @param session The persisted session row being resumed.
 * @returns The launcher and launch override for the resumed ExecutionContext.
 */
export function resumedLaunch(session: PipelineSessionRow): {
	launcher: RunLauncher;
	launchTarget: LaunchTargetOverrides | undefined;
} {
	return {
		launcher:
			storedLauncher(session.launcher, session.launcherSource) ??
			derivedLauncher(`pipeline-session:${session.id}`),
		launchTarget: launchTargetFromSessionRow(session),
	};
}
