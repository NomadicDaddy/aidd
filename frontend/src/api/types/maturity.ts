import type { AuditReportCodeChanges, AuditReportStaleReason } from './audits.ts';

export type MaturityStageId =
	'audited' | 'engaged' | 'mapped' | 'planned' | 'shipped' | 'specified' | 'structured';

export type MaturityArtifactStatus = 'fail' | 'fresh' | 'missing' | 'skipped' | 'stale';

export type MaturityStageStatus = 'complete' | 'empty' | 'partial';

export type MaturityInvocationKind = 'audit' | 'feature' | 'manual' | 'profile' | 'skill';

export type MaturityArtifactKind =
	| 'audit-dynamic'
	| 'catalog'
	| 'fs-any'
	| 'fs-dir'
	| 'fs-file'
	| 'synthetic-changelog'
	| 'synthetic-feature'
	| 'synthetic-release';

export interface MaturityAuditEntry {
	ageDays: null | number;
	auditName: string;
	changes: AuditReportCodeChanges | null;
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
	staleReasons: AuditReportStaleReason[];
}

export interface MaturityArtifact {
	audit?: MaturityAuditEntry;
	kind: MaturityArtifactKind;
	label: string;
	mtime: null | string;
	required: boolean;
	slug: string;
	status: MaturityArtifactStatus;
}

export interface MaturityStage {
	artifacts: MaturityArtifact[];
	complete: number;
	description: string;
	id: MaturityStageId;
	label: string;
	order: number;
	required: number;
	status: MaturityStageStatus;
}

export interface MaturityNextAction {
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

export interface MaturityStageStatusSummary {
	id: MaturityStageId;
	label: string;
	status: MaturityStageStatus;
}

/** Complete ladder, a first gap, or no score computed; readers decide by this, not by percent. */
export type MaturityState = 'complete' | 'gap' | 'unavailable';

export interface MaturityBadge {
	currentStageId: MaturityStageId | null;
	currentStageLabel: null | string;
	nextArtifactLabel: null | string;
	nextArtifactSlug: null | string;
	percent: number;
	stageStatuses: MaturityStageStatusSummary[];
	state: MaturityState;
}

export interface MaturityDetail extends MaturityBadge {
	auditProfileBucket: null | string;
	auditProfileLabel: null | string;
	nextAction: MaturityNextAction | null;
	/** Every stale item across all stages, listed whether or not coverage is full. */
	refreshActions: MaturityNextAction[];
	skip: string[];
	stages: MaturityStage[];
}
