import { PANEL_LAUNCHER } from 'aidd-shared/contracts/launcher';

import type { MaturityWaiverKind } from './types/maturity.ts';
import type { BackendName } from './types/skills.ts';

import { apiSend } from './client.ts';
import { projectApiPath } from './projectPath.ts';

export interface MaturityRunNextRequest {
	auditName?: string;
	/** Optional launch-target override for the run/session this action starts. */
	backend?: BackendName;
	model?: string;
	reasoningEffort?: string;
	slug: string;
}

export interface MaturityRunNextResponse {
	args?: string;
	auditName?: string;
	command?: string;
	hint?: string;
	invocation: string;
	postScript?: string;
	runId?: string;
	sessionId?: string;
	skillId?: string;
	slug: string;
	target?: string;
}

/** One row's change: restore it, or waive it with a reason (not applicable) or decision (deferred). */
export interface MaturityWaiverChange {
	slug: string;
	state: 'applicable' | MaturityWaiverKind;
	text?: string;
}

export interface MaturityWaiverFile {
	deferred: Record<string, string>;
	reasons: Record<string, string>;
	skip: string[];
}

export async function updateMaturityWaiver(
	projectId: string,
	change: MaturityWaiverChange,
): Promise<MaturityWaiverFile> {
	return await apiSend<MaturityWaiverFile>(
		`${projectApiPath(projectId)}/maturity/skip`,
		'POST',
		change,
	);
}

export async function runMaturityNext(
	projectId: string,
	body: MaturityRunNextRequest,
): Promise<MaturityRunNextResponse> {
	return await apiSend<MaturityRunNextResponse>(
		`${projectApiPath(projectId)}/maturity/run-next`,
		'POST',
		{ ...body, launcher: PANEL_LAUNCHER },
	);
}
