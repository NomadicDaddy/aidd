import { basename } from 'node:path';

import { isPipelineSessionId } from '../../pipeline/sessionId.ts';
import { type AiddMode, type BackendName, backendNames, modeNames } from '../../plan/types.ts';
import {
	type AiddRunDriver,
	type AiddRunProvenance,
	parseAiddRunDriver,
	parseAiddRunProvenance,
	unknownAiddRunDriver,
} from '../../run-provenance.ts';
import { runStopFilePath } from '../paths.ts';
import { assertRunIdFileSafe, createCliActiveRunId } from './locate.ts';
import {
	asRunInitiator,
	type CliActiveRunSource,
	isCliActiveRunSource,
	type RunInitiator,
} from './provenance.ts';

export const CLI_ACTIVE_RUN_STALE_MS = 120_000;
// Atomic-write temp files older than this are assumed orphaned by a crashed/killed writer and are
// swept. The window is comfortably longer than any single write+rename so a temp belonging to a
// live concurrent writer (e.g. the web supervisor mid-write) is never removed out from under it.
export const ACTIVE_RUN_TEMP_STALE_MS = 60_000;
export const COMPLETED_RUN_TTL_MS = 86_400_000;

const TERMINAL_STATES: ReadonlySet<string> = new Set([
	'blocked',
	'completed',
	'failed',
	'stopped',
	'waiting_approval',
]);

export interface CliActiveRunRecord extends AiddRunDriver, AiddRunProvenance {
	aiSummary: null | string;
	backend: BackendName;
	/** Set only when provider rest moved this run off the backend it asked for. */
	backendSubstitution?: string;
	cachedTokens: null | number;
	commandArgs: null | string[];
	completedAt: null | number;
	costUsd: null | number;
	durationMs: null | number;
	exitCode: null | number;
	filesChanged: null | number;
	heartbeatAt: number;
	id: string;
	/** Null when nothing was recorded; never inferred after the fact. */
	initiator: null | RunInitiator;
	inputTokens: null | number;
	linesAdded: null | number;
	linesRemoved: null | number;
	logPath: null | string;
	mode: AiddMode;
	model: null | string;
	outputTokens: null | number;
	pid: null | number;
	/** The pid's process start time (see runProcessLiveness); null when unknown or not recorded. */
	pidStartId: null | string;
	/** The pipeline session the run is a step of; absent for a run outside one. */
	pipelineSessionId?: string;
	projectName: string;
	projectPath: string;
	provider: null | string;
	reasoningEffort: null | string;
	reasoningTokens: null | number;
	/** The sha256 of the `aidd records` bundle staged for this run, if one was (consolidation). */
	recordsBundleSha256: null | string;
	source: CliActiveRunSource;
	startedAt: number;
	state: string;
	stopFile: string;
	stopReason: null | string;
	summary: null | string;
	/** How a worktree run's worktree resolved; 'held' keeps it for review and from any retry. */
	worktreeMergeStatus: null | string;
}

// Terminal-only output metrics: git diffstat over the run's attributed commits plus the run's
// token totals. Null until the final summary lands (and forever, for records written by older
// CLI versions — parsers must treat absence as null, never reject the record).
const CLI_RUN_OUTPUT_METRIC_KEYS = [
	'cachedTokens',
	'filesChanged',
	'inputTokens',
	'linesAdded',
	'linesRemoved',
	'outputTokens',
	'reasoningTokens',
] as const satisfies readonly (keyof CliActiveRunRecord)[];

export type CliRunOutputMetricKey = (typeof CLI_RUN_OUTPUT_METRIC_KEYS)[number];

const backendNameSet = new Set<string>(backendNames);
const modeNameSet = new Set<string>(modeNames);

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function isStringOrNull(value: unknown): value is null | string {
	return typeof value === 'string' || value === null;
}

// A value that isn't a session id is left out, as a driver this reader can't interpret is.
function pipelineSessionField(id: unknown): { pipelineSessionId?: string } {
	return isPipelineSessionId(id) ? { pipelineSessionId: id } : {};
}

export function parseCliActiveRunRecord(value: unknown): CliActiveRunRecord | undefined {
	if (!isObject(value)) return undefined;
	const aiddProvenance = parseAiddRunProvenance(value);
	if (!aiddProvenance) return undefined;
	// A driver this reader cannot interpret (a newer kind, a bad hash) still belongs to a real run.
	const runDriver = parseAiddRunDriver(value) ?? unknownAiddRunDriver;
	const {
		aiSummary,
		backend,
		commandArgs,
		completedAt,
		durationMs,
		exitCode,
		heartbeatAt,
		id,
		initiator,
		logPath,
		mode,
		model,
		pid,
		projectName,
		projectPath,
		provider,
		reasoningEffort,
		source,
		startedAt,
		state,
		stopFile,
		stopReason,
		summary,
	} = value;
	if (!isCliActiveRunSource(source)) return undefined;
	if (typeof backend !== 'string' || !backendNameSet.has(backend)) return undefined;
	if (!(completedAt === undefined || completedAt === null || isFiniteNumber(completedAt)))
		return undefined;
	if (!(durationMs === undefined || durationMs === null || isFiniteNumber(durationMs)))
		return undefined;
	if (!(exitCode === undefined || exitCode === null || isFiniteNumber(exitCode)))
		return undefined;
	if (!isFiniteNumber(heartbeatAt)) return undefined;
	if (typeof id !== 'string' || id.length === 0) return undefined;
	if (typeof mode !== 'string' || !modeNameSet.has(mode)) return undefined;
	if (!isStringOrNull(model)) return undefined;
	if (!(pid === null || isFiniteNumber(pid))) return undefined;
	if (typeof projectName !== 'string' || projectName.length === 0) return undefined;
	if (typeof projectPath !== 'string' || projectPath.length === 0) return undefined;
	// Optional on every record: an absent value normalizes to null below.
	const { pidStartId, recordsBundleSha256, worktreeMergeStatus } = value;
	const strings = [aiSummary, logPath, pidStartId, provider, reasoningEffort, stopReason];
	for (const optional of [...strings, recordsBundleSha256, worktreeMergeStatus]) {
		if (!(optional === undefined || isStringOrNull(optional))) return undefined;
	}
	if (!isFiniteNumber(startedAt)) return undefined;
	if (typeof state !== 'string' || state.length === 0) return undefined;
	if (typeof stopFile !== 'string' || stopFile.length === 0) return undefined;
	if (!isStringOrNull(summary)) return undefined;
	if (!(
		commandArgs === undefined ||
		commandArgs === null ||
		(Array.isArray(commandArgs) &&
			commandArgs.every((item): item is string => typeof item === 'string'))
	)) {
		return undefined;
	}
	// Output metrics are optional (records from older CLI versions omit them); a present value
	// must be a finite number or null.
	const outputMetrics: Partial<Record<CliRunOutputMetricKey, null | number>> = {};
	for (const key of CLI_RUN_OUTPUT_METRIC_KEYS) {
		const metric = value[key];
		if (!(metric === undefined || metric === null || isFiniteNumber(metric))) return undefined;
		outputMetrics[key] = metric ?? null;
	}
	const costUsd = value.costUsd;
	if (!(costUsd === undefined || costUsd === null || isFiniteNumber(costUsd))) return undefined;
	const substitution = value.backendSubstitution;
	if (!(substitution === undefined || typeof substitution === 'string')) return undefined;
	return {
		...aiddProvenance,
		...runDriver,
		aiSummary: aiSummary ?? null,
		backend,
		...(substitution === undefined ? {} : { backendSubstitution: substitution }),
		commandArgs: commandArgs ? [...commandArgs] : null,
		completedAt: completedAt ?? null,
		costUsd: typeof costUsd === 'number' && costUsd > 0 ? costUsd : null,
		durationMs: durationMs ?? null,
		exitCode: exitCode ?? null,
		heartbeatAt,
		id,
		initiator: asRunInitiator(initiator),
		logPath: logPath ?? null,
		mode,
		model,
		pid,
		pidStartId: pidStartId ?? null,
		...pipelineSessionField(value.pipelineSessionId),
		projectName,
		projectPath,
		provider: provider ?? null,
		reasoningEffort: reasoningEffort ?? null,
		recordsBundleSha256: isStringOrNull(recordsBundleSha256) ? recordsBundleSha256 : null,
		source,
		startedAt,
		state,
		stopFile,
		stopReason: stopReason ?? null,
		summary,
		worktreeMergeStatus: isStringOrNull(worktreeMergeStatus) ? worktreeMergeStatus : null,
		...outputMetrics,
	} as CliActiveRunRecord;
}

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

export function isCliRunTerminal(record: CliActiveRunRecord): boolean {
	return TERMINAL_STATES.has(record.state);
}
