import { basename } from 'node:path';

import type { AiddMode, BackendName } from '../../plan/types.ts';
import type { AiddRunDriver, AiddRunProvenance } from '../../run-provenance.ts';
import type { CliActiveRunSource, RunInitiator } from './provenance.ts';

import { runStopFilePath } from '../paths.ts';
import { assertRunIdFileSafe, createCliActiveRunId } from './locate.ts';
import { type CliActiveRunRecord, pipelineSessionField } from './record.ts';

export function createCliActiveRunRecord(input: {
	aiddProvenance?: AiddRunProvenance;
	backend: BackendName;
	backendSubstitution?: string | undefined;
	commandArgs?: null | readonly string[];
	id?: string;
	initiator?: RunInitiator;
	logPath?: null | string;
	mode: AiddMode;
	model: string | undefined;
	pidStartId?: null | string;
	pipelineSessionId?: string | undefined;
	projectDir: string;
	provider: string | undefined;
	reasoningEffort: string;
	recordsBundleSha256?: null | string;
	runDriver?: AiddRunDriver;
	source?: CliActiveRunSource;
}): CliActiveRunRecord {
	const now = Date.now();
	const id = input.id ?? createCliActiveRunId(now);
	assertRunIdFileSafe(id);
	return {
		aiddDirty: input.aiddProvenance?.aiddDirty ?? null,
		aiddRevision: input.aiddProvenance?.aiddRevision ?? null,
		aiddVersion: input.aiddProvenance?.aiddVersion ?? null,
		aiSummary: null,
		backend: input.backend,
		...(input.backendSubstitution ? { backendSubstitution: input.backendSubstitution } : {}),
		cachedTokens: null,
		commandArgs: input.commandArgs ? [...input.commandArgs] : null,
		completedAt: null,
		costUsd: null,
		driverId: input.runDriver?.driverId ?? null,
		driverKind: input.runDriver?.driverKind ?? null,
		driverSha256: input.runDriver?.driverSha256 ?? null,
		durationMs: null,
		errorMessage: null,
		exitCode: null,
		filesChanged: null,
		heartbeatAt: now,
		id,
		// A bare CLI invocation is a person at a terminal. Web, director and scheduled launches
		// override this across the env handoff, the same way they already override `source`.
		initiator: input.initiator ?? 'operator',
		inputTokens: null,
		linesAdded: null,
		linesRemoved: null,
		logPath: input.logPath ?? null,
		mode: input.mode,
		model: input.model ?? null,
		outputTokens: null,
		pid: typeof process.pid === 'number' ? process.pid : null,
		pidStartId: input.pidStartId ?? null,
		...pipelineSessionField(input.pipelineSessionId),
		projectName: basename(input.projectDir),
		projectPath: input.projectDir,
		provider: input.provider ?? null,
		reasoningEffort: input.reasoningEffort,
		reasoningTokens: null,
		recordsBundleSha256: input.recordsBundleSha256 ?? null,
		source: input.source ?? 'cli',
		startedAt: now,
		state: 'starting',
		stopFile: runStopFilePath(input.projectDir, id),
		stopReason: null,
		summary: null,
		worktreeMergeStatus: null,
	};
}
