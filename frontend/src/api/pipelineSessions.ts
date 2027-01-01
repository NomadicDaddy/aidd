import { PANEL_LAUNCHER } from 'aidd-shared/contracts/launcher';

import type {
	PipelineSessionLook,
	PipelineSessionRecord,
	PipelineSessionReport,
	PipelineSessionStatus,
	SendBackRequest,
	SessionEvidence,
	SessionLanding,
	SessionSending,
} from './types.ts';

import { apiGet, apiSend } from './client.ts';

export interface PipelineSessionsPage {
	nextCursor: null | string;
	sessions: PipelineSessionRecord[];
}

export interface ListPipelineSessionsParams {
	cursor?: string;
	limit?: number;
}

export async function getPipelineSessionReport(id: string): Promise<PipelineSessionReport> {
	const response = await apiGet<{ report: PipelineSessionReport }>(
		`/api/v1/pipeline-sessions/${id}/report`,
	);
	return response.report;
}

/** What a person looks at in the session's held or landed work; null when it held nothing. */
export async function getPipelineSessionLook(id: string): Promise<null | PipelineSessionLook> {
	const response = await apiGet<{ look: null | PipelineSessionLook }>(
		`/api/v1/pipeline-sessions/${id}/look`,
	);
	return response.look;
}

/** A picture or log the session's list names. */
export async function getSessionEvidence(id: string, path: string): Promise<SessionEvidence> {
	const response = await apiGet<{ evidence: SessionEvidence }>(
		`/api/v1/pipeline-sessions/${id}/evidence?path=${encodeURIComponent(path)}`,
	);
	return response.evidence;
}

/**
 * Lands exactly the version the page shows, where the page says it would land, and closes its task.
 * For work that has landed, only the closing is left.
 */
export async function landPipelineSession(input: {
	id: string;
	look: Pick<PipelineSessionLook, 'destination' | 'head'>;
}): Promise<SessionLanding> {
	const { destination, head } = input.look;
	const response = await apiSend<{ landing: SessionLanding }>(
		`/api/v1/pipeline-sessions/${input.id}/land`,
		'POST',
		{ destination, head },
	);
	return response.landing;
}

/** Sends points back on exactly the version the page shows. */
export async function sendPointsBack({
	id,
	request,
}: {
	id: string;
	request: SendBackRequest;
}): Promise<SessionSending> {
	const response = await apiSend<{ sending: SessionSending }>(
		`/api/v1/pipeline-sessions/${id}/send-back`,
		'POST',
		{ ...request, launcher: PANEL_LAUNCHER },
	);
	return response.sending;
}

export async function listPipelineSessions(
	params: ListPipelineSessionsParams = {},
): Promise<PipelineSessionsPage> {
	const search = new URLSearchParams();
	if (params.cursor) search.set('cursor', params.cursor);
	if (params.limit !== undefined) search.set('limit', String(params.limit));
	const query = search.toString();
	return apiGet<PipelineSessionsPage>(`/api/v1/pipeline-sessions${query ? `?${query}` : ''}`);
}

/** Every finished session that waits for somebody, newest first, whatever finished since. */
export async function listWaitingPipelineSessions(): Promise<PipelineSessionRecord[]> {
	const response = await apiGet<{ sessions: PipelineSessionRecord[] }>(
		'/api/v1/pipeline-sessions/waiting',
	);
	return response.sessions;
}

/**
 * Stops a session. The first Stop lets its run end at its iteration boundary and answers
 * 'stopping' while it works; `force`, offered while stopping, kills the run tree.
 * @returns The session's status after the request.
 */
export async function stopPipelineSession(input: {
	force: boolean;
	id: string;
}): Promise<PipelineSessionStatus> {
	const response = await apiSend<{ ok: true; status: PipelineSessionStatus }>(
		`/api/v1/pipeline-sessions/${input.id}/stop`,
		'POST',
		{ force: input.force },
	);
	return response.status;
}
