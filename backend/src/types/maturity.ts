export type MaturityStageId =
	'audited' | 'engaged' | 'mapped' | 'planned' | 'shipped' | 'specified' | 'structured';

export type MaturityArtifactStatus = 'fail' | 'fresh' | 'missing' | 'skipped' | 'stale';

export type MaturityStageStatus = 'complete' | 'empty' | 'partial';

export type MaturityInvocationKind = 'audit' | 'feature' | 'manual' | 'profile' | 'skill';

export interface MaturityAuditEntryDto {
	ageDays: null | number;
	auditName: string;
	changes: {
		codeCommits: number;
		sourceFiles: number;
		sourceLines: number;
	} | null;
	freshness: 'fresh' | 'missing' | 'stale';
	/** This audit's newest recorded completion in the run ledger, or null when no run recorded one. */
	lastCompletion: {
		findings: number;
		finishedAt: null | string;
		runId: null | string;
	} | null;
	lastReportAt: null | string;
	/** The newest report file of any kind, including one recording that the audit could not run. */
	latestReportFileAt: null | string;
	skipped: boolean;
	staleReasons: ('age' | 'baseline_missing' | 'code_commits' | 'source_files' | 'source_lines')[];
}

export interface MaturityArtifactDto {
	audit?: MaturityAuditEntryDto;
	kind:
		| 'audit-dynamic'
		| 'catalog'
		| 'fs-any'
		| 'fs-dir'
		| 'fs-file'
		| 'synthetic-changelog'
		| 'synthetic-feature'
		| 'synthetic-release';
	label: string;
	mtime: null | string;
	required: boolean;
	slug: string;
	status: MaturityArtifactStatus;
}

export interface MaturityStageDto {
	artifacts: MaturityArtifactDto[];
	complete: number;
	description: string;
	id: MaturityStageId;
	label: string;
	order: number;
	required: number;
	status: MaturityStageStatus;
}

export interface MaturityNextActionDto {
	args?: string;
	auditName?: string;
	command?: string;
	hint?: string;
	invocation: MaturityInvocationKind;
	postScript?: string;
	skillId?: string;
	slug: string;
	stageId: MaturityStageId;
	target?: string;
}

/**
 * Which of three states a project's maturity is in. A complete ladder and an uncomputed score both
 * leave `currentStageId` null, so every reader decides by this, never by a null stage or a percent.
 */
export type MaturityState = 'complete' | 'gap' | 'unavailable';

export interface MaturityBadgeDto {
	currentStageId: MaturityStageId | null;
	currentStageLabel: null | string;
	nextArtifactLabel: null | string;
	nextArtifactSlug: null | string;
	percent: number;
	stageStatuses: {
		id: MaturityStageId;
		label: string;
		status: MaturityStageStatus;
	}[];
	state: MaturityState;
}

export interface MaturityDto extends MaturityBadgeDto {
	auditProfileBucket: null | string;
	auditProfileLabel: null | string;
	nextAction: MaturityNextActionDto | null;
	/** Every stale item across all stages, listed whether or not coverage is full. */
	refreshActions: MaturityNextActionDto[];
	skip: string[];
	stages: MaturityStageDto[];
}
