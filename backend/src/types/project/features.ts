export interface WebFeatureStats {
	closed: number;
	/** Records the owner has set aside. They are in no other count, `total` included: progress is
	 * measured against the work that is planned, with this figure shown beside it. */
	deferred: number;
	dependencyBlocked: number;
	failing: number;
	open: number;
	passing: number;
	total: number;
	waitingApproval: number;
}

export interface WebFeatureSummaryDto {
	audit: number;
	completed: number;
	feature: number;
	pending: number;
	remediation: number;
	total: number;
}

export type WebFeatureStatusType = 'audit' | 'feature' | 'remediation';

export interface WebFeatureStatusEntryDto {
	completed: boolean;
	directory: string;
	/** The branch a record held for review waits on; absent for every other record. */
	heldBranch?: string;
	id: string;
	priority: null | number | string;
	status: null | string;
	title: string;
	type: WebFeatureStatusType;
	updatedAt: null | string;
	/** What a parked record waits on: a blocked record's waitsOn, or who accepts one awaiting acceptance
	 * and what they owe. Absent for every other record. */
	waitsOn?: string;
}

export interface ProjectFeatureDto {
	[key: string]: unknown;
	directory?: string | undefined;
	id: string;
	milestone?: null | string | undefined;
}
