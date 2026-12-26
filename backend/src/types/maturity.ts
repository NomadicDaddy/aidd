export type MaturityStageId =
	'audited' | 'engaged' | 'mapped' | 'planned' | 'shipped' | 'specified' | 'structured';

/** `skipped` is a not-applicable row, outside the denominator; `deferred` stays in it, uncovered. */
export type MaturityArtifactStatus =
	'deferred' | 'fail' | 'fresh' | 'missing' | 'skipped' | 'stale';

/** An operator's recorded decision on a row: its reason (not applicable) or decision (deferred). */
export interface MaturityWaiverDto {
	kind: 'deferred' | 'not_applicable';
	/** Null only for a not-applicable row recorded before reasons were kept. */
	text: null | string;
}

/**
 * Evidence coverage over required rows. `covered` (fresh plus stale) over `applicable`, which leaves
 * out not-applicable rows and keeps deferred ones; `missing` is what remains uncovered and undeferred.
 */
export interface MaturityCoverageDto {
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

export interface MaturityAuditEntryDto {
	ageDays: null | number;
	auditName: string;
	changes: {
		codeCommits: number;
		sourceFiles: number;
		sourceLines: number;
	} | null;
	/** Deferred by the operator: kept in the denominator, never offered as the next action. */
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
	waiver?: MaturityWaiverDto;
}

/**
 * Where a local tag's commit sits against HEAD. `unknown` is a shallow history or a failed
 * comparison: the commit is shown with no distance or divergence claimed.
 */
export type ReleaseTagPosition = 'after' | 'at-head' | 'before' | 'diverged' | 'unknown';

/** One local tag found for the Release evidence stage's detail lines. */
export interface ReleaseTagDto {
	/** The tagged commit, peeled from an annotated tag. */
	commit: string;
	/** Tagger date for an annotated tag, the commit's committer date for a lightweight one. */
	date: string;
	/** Commits between the tag and HEAD for `before` and `after`; null otherwise. */
	distance: null | number;
	kind: 'annotated' | 'lightweight';
	position: ReleaseTagPosition;
	tag: string;
}

/**
 * What a project's local tags point at, read on the detail view only. It never changes the stage's
 * completion, which is local tag presence; a failed lookup is `unavailable`, never "no tags".
 */
export type ReleaseEvidenceDto =
	| {
			deployment: null | ReleaseTagDto;
			head: string;
			status: 'read';
			version: null | ReleaseTagDto;
	  }
	| {
			reason: 'git-failed' | 'no-head' | 'not-a-repository' | 'timed-out';
			status: 'unavailable';
	  };

export interface MaturityStageDto {
	artifacts: MaturityArtifactDto[];
	/** Required rows with evidence, fresh or stale. */
	complete: number;
	/** Required rows deferred: counted in `required`, not in `complete`. */
	deferred: number;
	description: string;
	id: MaturityStageId;
	label: string;
	/** Required rows not applicable: in neither count. */
	notApplicable: number;
	order: number;
	/** Applicable required rows: not-applicable ones left out, deferred ones kept. */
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
	coverage: MaturityCoverageDto;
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
	/** The audit rows' own coverage, apart from the project artifacts. */
	auditCoverage: MaturityCoverageDto;
	auditProfileBucket: null | string;
	auditProfileLabel: null | string;
	/** Delivery beside coverage: passing records of planned ones, and the open count. */
	features: { open: number; passing: number; total: number };
	nextAction: MaturityNextActionDto | null;
	/** Every stale item across all stages, listed whether or not coverage is full. */
	refreshActions: MaturityNextActionDto[];
	stages: MaturityStageDto[];
}
