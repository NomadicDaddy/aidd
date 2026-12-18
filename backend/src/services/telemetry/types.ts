import type { OutcomeRate } from 'aidd-shared/outcome-measures';

export type TelemetryResourceType = 'recipe' | 'run' | 'skill';
export type TelemetryInvocationSource = 'cli' | 'recipe-step' | 'scheduled' | 'web';
export type TelemetryInvocationStatus = 'completed' | 'failed' | 'killed' | 'running' | 'stopped';
export type TelemetryRunStatus = 'waiting_approval' | TelemetryInvocationStatus;

export interface RecordStartInput {
	argsPresent?: boolean | undefined;
	backend?: null | string | undefined;
	model?: null | string | undefined;
	parentInvocationId?: string | undefined;
	parentResourceId?: string | undefined;
	parentResourceType?: TelemetryResourceType | undefined;
	projectName: string;
	projectPath: string;
	resourceId: string;
	resourceName: string;
	resourceSha256?: string | undefined;
	resourceType: TelemetryResourceType;
	runId?: string | undefined;
	sessionId?: string | undefined;
	source: TelemetryInvocationSource;
	startedAt: number;
}

export interface RecordCompletionInput {
	completedAt: number;
	durationMs: number;
	errorMessage?: null | string | undefined;
	exitCode?: null | number | undefined;
	status: TelemetryInvocationStatus;
}

/** Usage per resource, with what is needed to tell a real zero from missing history. */
export interface ResourceCoverageUsage {
	/**
	 * The instant from which recorded history is complete, or null when coverage is unknown. A
	 * window is covered only when this is at or before `windowStart`.
	 */
	coveredSince: null | number;
	resources: ResourceUsageRow[];
	/** The lower bound the server applied to `startedAt`, or null when no window was asked for. */
	windowStart: null | number;
}

export interface ResourceUsageRow {
	avgDurationMs: null | number;
	completed: number;
	failed: number;
	flagged: number;
	killed: number;
	lastUsedAt: null | number;
	nested: number;
	noWork: number;
	resourceId: string;
	resourceName: string;
	resourceType: TelemetryResourceType;
	running: number;
	stopped: number;
	topLevel: number;
	total: number;
	warnings: number;
}

export interface ProjectCostRow {
	/** Invocations whose run reported a positive cost, so unpriced work is not read as free. */
	costedInvocationCount: number;
	/** Sum of positive costUsd over the distinct runs the window's invocations point at. */
	costUsd: number;
	invocationCount: number;
	lastInvocationAt: number;
	projectName: string;
	projectPath: string;
}

export interface TimeseriesPoint {
	bucket: number;
	completed: number;
	failed: number;
	flagged: number;
	killed: number;
	noWork: number;
	running: number;
	stopped: number;
	total: number;
	warnings: number;
}

export interface BackendUsageRow {
	backend: null | string;
	count: number;
}

export interface SkillRevisionUsage {
	avgDurationMs: null | number;
	cachedTokens: number;
	completed: number;
	failed: number;
	flagged: number;
	inputTokens: number;
	killed: number;
	lastUsedAt: number;
	noWork: number;
	outputTokens: number;
	reasoningTokens: number;
	resourceSha256: null | string;
	/** Runs this revision drove whose attributed commits were undone by a standard revert. */
	revertRate: OutcomeRate;
	running: number;
	runsWithTokenData: number;
	stopped: number;
	total: number;
	totalTokens: number;
	warnings: number;
}

// Per-bucket sums of run output metrics. `runs` counts every terminal run in the bucket;
// `runsWithLineData`/`runsWithTokenData` count how many contributed to each sum, so the UI can
// flag buckets where most runs captured no metrics instead of reading a low bar as low output.
export interface OutputTimeseriesPoint {
	bucket: number;
	cachedTokens: number;
	filesChanged: number;
	inputTokens: number;
	linesAdded: number;
	linesRemoved: number;
	outputTokens: number;
	reasoningTokens: number;
	runs: number;
	runsWithFileData: number;
	runsWithLineData: number;
	runsWithTokenData: number;
}

export interface InvocationRecord {
	argsPresent: boolean;
	backend: null | string;
	completedAt: null | number;
	durationMs: null | number;
	errorMessage: null | string;
	exitCode: null | number;
	id: string;
	model: null | string;
	parentInvocationId: null | string;
	parentResourceId: null | string;
	parentResourceName: null | string;
	parentResourceType: null | TelemetryResourceType;
	projectName: string;
	projectPath: string;
	resourceId: string;
	resourceName: string;
	resourceSha256: null | string;
	resourceType: TelemetryResourceType;
	runExitCode: null | number;
	runId: null | string;
	// Authoritative facts copied from the linked `runs` row (null for non-run invocations), so the
	// UI can derive the same outcome the Runs page shows via the shared classifier.
	runStatus: null | TelemetryRunStatus;
	runStopReason: null | string;
	runSummary: null | string;
	sessionId: null | string;
	source: TelemetryInvocationSource;
	startedAt: number;
	status: TelemetryInvocationStatus;
}

export interface ResourceDetail {
	backendCounts: BackendUsageRow[];
	recent: InvocationRecord[];
	revisions: SkillRevisionUsage[];
	usage: ResourceUsageRow;
}
