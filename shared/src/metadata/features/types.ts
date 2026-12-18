import { z } from 'zod/v4';

// Why a feature was parked as waiting_approval: which gate command(s) failed, an excerpt of the
// failing output, and the machine reason. Persisted onto the feature record at parking time so the
// decision queue and the next run's agent can see what they are approving past instead of a blind
// bounce (see the waiting-approval-gate-context feature).
/**
 * Why a record was parked, so its return never string-matches `reason`: `failed-gate` for a
 * completion a red gate kept from committing (it returns to backlog once a coding run ends green
 * with its work committed), `blocked-verification` for a claimed completion the agent could not
 * verify (it waits for a person). A park with no kind is left alone.
 */
export const FEATURE_PARK_KINDS = ['blocked-verification', 'failed-gate'] as const;

/** The park kind of a record whose completing run kept its commits on a held branch for review:
 * it carries the branch pin instead of gate output, and only a person moves it on (after
 * `aidd land`, through `aidd records change`). */
export const HELD_FOR_REVIEW_PARK_KIND = 'held-for-review';

/** Uncommitted work a run's teardown kept for this record on `refs/aidd/kept/<runId>`. It is a
 * pointer only: writing it never changes the record's status. */
const keptWorkPointerSchema = z.object({
	commit: z.string(),
	parent: z.string(),
	ref: z.string(),
	runId: z.string(),
});

const gateBlockingContextSchema = z.object({
	commands: z.array(z.string()),
	kept: keptWorkPointerSchema.optional(),
	kind: z.enum(FEATURE_PARK_KINDS).optional(),
	outcomeStatus: z.string().optional(),
	outputExcerpt: z.string(),
	parkedAt: z.string(),
	reason: z.string(),
});

const heldBlockingContextSchema = z.object({
	held: z.object({
		branch: z.string(),
		/** What the run stamped when it completed the record, kept for a later step of the hold. */
		completedAt: z.string().optional(),
		head: z.string(),
		runId: z.string(),
		shippedVersion: z.string().optional(),
		worktree: z.string(),
	}),
	kind: z.literal(HELD_FOR_REVIEW_PARK_KIND),
	parkedAt: z.string(),
	reason: z.string(),
});

const featureBlockingContextSchema = z.union([
	heldBlockingContextSchema,
	gateBlockingContextSchema,
]);

export type GateBlockingContext = z.infer<typeof gateBlockingContextSchema>;
export type HeldBlockingContext = z.infer<typeof heldBlockingContextSchema>;
export type FeatureBlockingContext = z.infer<typeof featureBlockingContextSchema>;

/** The held branch pin of a record parked for review, or undefined for any other record. */
export function heldForReview(feature: {
	blockingContext?: unknown;
}): HeldBlockingContext | undefined {
	const parsed = heldBlockingContextSchema.safeParse(feature.blockingContext);
	return parsed.success ? parsed.data : undefined;
}

export const featureSchema = z
	.object({
		auditSource: z.string().optional(),
		blockingContext: featureBlockingContextSchema.optional(),
		category: z.string().optional(),
		/** When the feature entered `completed`. Stamped by writeFeature, cleared on reopen. */
		completedAt: z.string().optional(),
		createdAt: z.string().optional(),
		dependencies: z.array(z.string()).optional(),
		description: z.string().optional(),
		directory: z.string().optional(),
		fingerprint: z
			.string()
			.regex(/^f1-[a-f0-9]{64}$/)
			.optional(),
		id: z.string(),
		passes: z.boolean().optional(),
		priority: z.union([z.number(), z.string()]).optional(),
		shippedVersion: z.string().optional(),
		status: z.string().optional(),
		title: z.string().optional(),
		updatedAt: z.string().optional(),
	})
	.passthrough();

export const FEATURE_ID_PATTERN =
	/^((feature|spernakit|audit-[a-z]+(-[a-z]+)*)-[0-9]+-[a-zA-Z0-9-]+|remediation(-[0-9]+)?-[a-zA-Z0-9-]+|[a-z][a-z0-9]*(-[a-z0-9]+)*)$/;

export type Feature = z.infer<typeof featureSchema>;

export interface FeatureQuery {
	/** Keep only the records the project page counts as audit findings (see isSweepAuditFinding). */
	auditOnly?: boolean;
	featureDirectory?: string;
	filters?: { field: string; value: string }[];
	includeAudit?: boolean;
	milestoneFeatureDirectories?: string[];
}

export interface FeatureSelectionOptions {
	allFeatures?: Feature[];
	includeAudit?: boolean;
}

export interface FeatureStats {
	byCategoryPriority: {
		category: string;
		p1: number;
		p2: number;
		p3: number;
		p4: number;
		total: number;
	}[];
	closed: number;
	/** Records the owner has set aside. They are in `total` and in none of `open`, `failing`,
	 * `dependencyBlocked` or `waitingApproval`. */
	deferred: number;
	/** Unfinished features that selection would otherwise be free to pick but cannot, because their own
	 * dependencies are not all passing. Excludes `waiting_approval`, matching the eligibility test in
	 * `selectFeatureCandidates`: those are held by approval rather than topology, and counting them
	 * here would overstate how much work is unblockable by finishing prerequisites. Counted separately
	 * from `open` (which includes them) because a backlog that is large but mostly dependency-blocked
	 * needs unblocking work, not more features — a distinction invisible from the other counts. */
	dependencyBlocked: number;
	failing: number;
	open: number;
	passing: number;
	total: number;
	waitingApproval: number;
}

export type FeatureStatusType = 'audit' | 'feature' | 'remediation';

export interface FeatureValidationIssue {
	id: string;
	message: string;
	path?: string;
}

export interface FeatureValidationResult {
	issues: FeatureValidationIssue[];
	total: number;
	valid: boolean;
	warnings?: FeatureValidationIssue[];
}

export interface FeatureCollectionValidationResult {
	issues: FeatureValidationIssue[];
	warnings: FeatureValidationIssue[];
}
