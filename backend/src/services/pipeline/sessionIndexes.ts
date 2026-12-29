import type { pipelineStepResults } from '../../db/schema.ts';
import type { PipelineActiveTopLevelStep, PipelineExecutionIdentity } from '../../types.ts';

// Per-session indexes over step and run rows, which the report builder reads its records from.

interface PipelineRunIdentityRow extends PipelineExecutionIdentity {
	id: string;
	pipelineSessionId: null | string;
}

export interface PipelineIdentityIndexes {
	byRunId: Map<string, PipelineExecutionIdentity>;
	bySessionId: Map<string, PipelineExecutionIdentity[]>;
	parkedWorkBySessionId: Map<string, number>;
}

export interface PipelineProgressIndexes {
	activeBySessionId: Map<string, PipelineActiveTopLevelStep>;
	completedBySessionId: Map<string, number>;
	skippedBySessionId: Map<string, number>;
}

function sequenceCounts(bySessionId: Map<string, Set<number>>): Map<string, number> {
	return new Map([...bySessionId].map(([sessionId, sequences]) => [sessionId, sequences.size]));
}

export function indexTopLevelStepProgress(
	rows: (typeof pipelineStepResults.$inferSelect)[],
): PipelineProgressIndexes {
	const activeBySessionId = new Map<string, PipelineActiveTopLevelStep>();
	const completedSequencesBySessionId = new Map<string, Set<number>>();
	const skippedSequencesBySessionId = new Map<string, Set<number>>();
	const displayOrderBySessionId = new Map<string, number>();
	for (const row of rows) {
		if (row.depth !== 0 || row.parentStepResultId !== null || row.phase !== 'step') continue;
		if (row.status === 'completed' || row.status === 'skipped') {
			const bySessionId =
				row.status === 'completed'
					? completedSequencesBySessionId
					: skippedSequencesBySessionId;
			const sequences = bySessionId.get(row.sessionId) ?? new Set<number>();
			sequences.add(row.sequenceNumber);
			bySessionId.set(row.sessionId, sequences);
			continue;
		}
		if (row.status !== 'queued' && row.status !== 'running') continue;
		const selectedDisplayOrder = displayOrderBySessionId.get(row.sessionId);
		if (selectedDisplayOrder !== undefined && selectedDisplayOrder >= row.displayOrder)
			continue;
		activeBySessionId.set(row.sessionId, {
			sequenceNumber: row.sequenceNumber,
			stepName: row.stepName,
		});
		displayOrderBySessionId.set(row.sessionId, row.displayOrder);
	}
	return {
		activeBySessionId,
		completedBySessionId: sequenceCounts(completedSequencesBySessionId),
		skippedBySessionId: sequenceCounts(skippedSequencesBySessionId),
	};
}

function executionIdentityKey(identity: PipelineExecutionIdentity): string {
	return [
		identity.backend ?? '',
		identity.model ?? '',
		identity.provider ?? '',
		identity.reasoningEffort ?? '',
	].join('\u001f');
}

export function indexExecutionIdentities(rows: PipelineRunIdentityRow[]): PipelineIdentityIndexes {
	const byRunId = new Map<string, PipelineExecutionIdentity>();
	const bySessionId = new Map<string, PipelineExecutionIdentity[]>();
	const keysBySessionId = new Map<string, Set<string>>();
	for (const row of rows) {
		const identity: PipelineExecutionIdentity = {
			backend: row.backend,
			model: row.model,
			provider: row.provider,
			reasoningEffort: row.reasoningEffort,
		};
		byRunId.set(row.id, identity);
		const sessionId = row.pipelineSessionId;
		if (sessionId === null) continue;
		const key = executionIdentityKey(identity);
		const keys = keysBySessionId.get(sessionId) ?? new Set<string>();
		if (keys.has(key)) continue;
		keys.add(key);
		keysBySessionId.set(sessionId, keys);
		const identities = bySessionId.get(sessionId) ?? [];
		identities.push(identity);
		bySessionId.set(sessionId, identities);
	}
	return { byRunId, bySessionId, parkedWorkBySessionId: new Map() };
}
