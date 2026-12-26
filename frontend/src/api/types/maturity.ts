import type { AuditReportCodeChanges, AuditReportStaleReason } from './audits.ts';

export type MaturityStageId =
	'audited' | 'engaged' | 'mapped' | 'planned' | 'shipped' | 'specified' | 'structured';

/** `skipped` is a not-applicable row, outside the denominator; `deferred` stays in it, uncovered. */
export type MaturityArtifactStatus =
	'deferred' | 'fail' | 'fresh' | 'missing' | 'skipped' | 'stale';

export type MaturityWaiverKind = 'deferred' | 'not_applicable';

/** An operator's recorded decision on a row: its reason (not applicable) or decision (deferred). */
export interface MaturityWaiver {
	kind: MaturityWaiverKind;
	/** Null only for a not-applicable row recorded before reasons were kept. */
	text: null | string;
}

/** Evidence coverage over required rows: `covered` (fresh plus stale) over `applicable`. */
export interface MaturityCoverage {
	applicable: number;
	covered: number;
	deferred: number;
	fresh: number;
	missing: number;
	notApplicable: number;
	stale: number;
}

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
	deferred: boolean;
	/** `not_applicable`: the audit is conditional and its report says it does not apply here. */
	freshness: 'fresh' | 'missing' | 'not_applicable' | 'stale';
	/** This audit's newest recorded completion in the run ledger, or null when no run recorded one. */
	lastCompletion: {
		findings: number;
		finishedAt: null | string;
		runId: null | string;
	} | null;
	lastReportAt: null | string;
	/** The newest report file of any kind, including one recording that the audit could not run. */
	latestReportFileAt: null | string;
	/** Marked not applicable by the operator, whatever its report says. */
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
	waiver?: MaturityWaiver;
}

export interface MaturityStage {
	artifacts: MaturityArtifact[];
	/** Required rows with evidence, fresh or stale. */
	complete: number;
	deferred: number;
	description: string;
	id: MaturityStageId;
	label: string;
	notApplicable: number;
	order: number;
	/** Applicable required rows: not-applicable ones left out, deferred ones kept. */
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
	coverage: MaturityCoverage;
	currentStageId: MaturityStageId | null;
	currentStageLabel: null | string;
	nextArtifactLabel: null | string;
	nextArtifactSlug: null | string;
	percent: number;
	stageStatuses: MaturityStageStatusSummary[];
	state: MaturityState;
}

export interface MaturityDetail extends MaturityBadge {
	auditCoverage: MaturityCoverage;
	auditProfileBucket: null | string;
	auditProfileLabel: null | string;
	/** Delivery beside coverage: passing records of planned ones, and the open count. */
	features: { open: number; passing: number; total: number };
	nextAction: MaturityNextAction | null;
	/** Every stale item across all stages, listed whether or not coverage is full. */
	refreshActions: MaturityNextAction[];
	stages: MaturityStage[];
}

/**
 * Where a local tag's commit sits against HEAD. `unknown` is a shallow history or a failed
 * comparison: the commit is shown with no distance or divergence claimed.
 */
export type ReleaseTagPosition = 'after' | 'at-head' | 'before' | 'diverged' | 'unknown';

/** One local tag found for the Release evidence stage's detail lines. */
export interface ReleaseTag {
	commit: string;
	/** Tagger date for an annotated tag, the commit's committer date for a lightweight one. */
	date: string;
	distance: null | number;
	kind: 'annotated' | 'lightweight';
	position: ReleaseTagPosition;
	tag: string;
}

/** What the local tags point at; a failed lookup is `unavailable`, never "no tags". */
export type ReleaseEvidence =
	| {
			deployment: null | ReleaseTag;
			head: string;
			status: 'read';
			version: null | ReleaseTag;
	  }
	| {
			reason: 'git-failed' | 'no-head' | 'not-a-repository' | 'timed-out';
			status: 'unavailable';
	  };
