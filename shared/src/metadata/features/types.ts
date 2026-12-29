import { z } from 'zod/v4';

// Why a run parked a feature as `blocked`: which gate command(s) failed, an excerpt of the failing
// output, and the machine reason. Persisted onto the feature record at parking time so the people
// clearing the park (and the next run's agent) see what it waits on instead of a blind bounce (see
// the waiting-approval-gate-context and blocked-status-for-condition-parked-records features).
/**
 * Why a run parked a record, so its return never string-matches `reason`. Each kind names what
 * clears it, in the context's `waitsOn` sentence:
 * - `failed-gate`: a completion a red gate kept from committing. It returns to backlog by itself
 *   once a coding run ends green with its work committed (gate-park-return.ts).
 * - `blocked-verification`: a live verification that never ran, admitted in a completion claim or
 *   stated by the agent that parked the record itself.
 * - `blocked-work`: the agent parked the record because something stopped it, and named no check.
 * - `flailing`: a run that stopped after repeated non-productive iterations.
 * - `verification-recovery`: a completion whose active verification timed out.
 * All but the first wait for a person, who returns the record to backlog, revises it or drops it.
 * Records parked before these statuses existed may carry no kind and stay `waiting_approval` until
 * their project's one-time move.
 */
export const FEATURE_PARK_KINDS = [
	'blocked-verification',
	'blocked-work',
	'failed-gate',
	'flailing',
	'verification-recovery',
] as const;

export type FeatureParkKind = (typeof FEATURE_PARK_KINDS)[number];

/** The park kind of a record whose completing run kept its commits on a held branch for review:
 * it carries the branch pin instead of gate output, and waits for `aidd land` of that branch. */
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
	/** Who or what clears the park, in one sentence. Required while the record is `blocked`. */
	waitsOn: z.string().optional(),
});

const heldBlockingContextSchema = z.object({
	held: z.object({
		branch: z.string(),
		/** What the run stamped when it completed the record, kept for a later step of the hold. */
		completedAt: z.string().optional(),
		head: z.string(),
		runId: z.string(),
		shippedVersion: z.string().optional(),
		shipsNothing: z.string().optional(),
		worktree: z.string(),
	}),
	kind: z.literal(HELD_FOR_REVIEW_PARK_KIND),
	parkedAt: z.string(),
	reason: z.string(),
	waitsOn: z.string().optional(),
});

/** What finished work in `awaiting_acceptance` waits for: who accepts it, the acceptance owed
 * (native acceptance in a named CLI, an installed-window check, a live update, a real-account
 * run), the commits that implement it and the gate that covers them. */
export const acceptanceContextSchema = z.object({
	acceptor: z.string().min(1),
	commits: z.array(z.string().min(1)).min(1),
	gate: z.string().min(1),
	owed: z.string().min(1),
});

/** The acceptance given, recorded when a record leaves `awaiting_acceptance` for `completed`. */
export const acceptanceSchema = z.object({
	at: z.string().min(1),
	by: z.string().min(1),
	evidence: z.string().min(1),
});

const featureBlockingContextSchema = z.union([
	heldBlockingContextSchema,
	gateBlockingContextSchema,
]);

export type GateBlockingContext = z.infer<typeof gateBlockingContextSchema>;
export type HeldBlockingContext = z.infer<typeof heldBlockingContextSchema>;

/** The held branch pin of a record parked for review, or undefined for any other record. */
export function heldForReview(feature: {
	blockingContext?: unknown;
}): HeldBlockingContext | undefined {
	const parsed = heldBlockingContextSchema.safeParse(feature.blockingContext);
	return parsed.success ? parsed.data : undefined;
}

export const featureSchema = z
	.object({
		/** The acceptance given when the record left `awaiting_acceptance` for `completed`. */
		acceptance: acceptanceSchema.optional(),
		/** What the record waits for while `awaiting_acceptance`, kept through later status changes. */
		acceptanceContext: acceptanceContextSchema.optional(),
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
		/** Why a completed record shipped nothing, instead of a shippedVersion (ships-nothing.ts). */
		shipsNothing: z.string().optional(),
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
	/** Finished work waiting on a named person's acceptance (`awaiting_acceptance`). */
	awaitingAcceptance: number;
	/** Records a run parked on a named condition (`blocked`). */
	blocked: number;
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
	 * `dependencyBlocked`, `waitingApproval`, `blocked` or `awaitingAcceptance`. */
	deferred: number;
	/** Unfinished features that selection would otherwise be free to pick but cannot, because their own
	 * dependencies are not all passing. Excludes the parked statuses (`waiting_approval`, `blocked`,
	 * `awaiting_acceptance`), matching the eligibility test in `selectFeatureCandidates`: those are held
	 * by a person or a condition rather than topology, and counting them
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
