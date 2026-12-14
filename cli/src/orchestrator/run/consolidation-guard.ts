import type { Feature } from 'aidd-shared/metadata/features';
import type { AiddStore } from 'aidd-shared/metadata/store';
import type { RunPlan } from 'aidd-shared/plan/types';

import { featureSchema } from 'aidd-shared/metadata/features';
import { isAuditFinding, isRemediationFeature } from 'aidd-shared/metadata/features/query';
import { metadataPath } from 'aidd-shared/metadata/paths';
import { featureRecordMissing } from 'aidd-shared/metadata/store/read-optional';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { RunAccumulator } from './types.ts';

import { writeConsolidationEvidence } from './consolidation-guard-evidence.ts';

// A consolidate-features run may fold away only a finding that was completed and passing when the
// run started. The skill's own eligibility helper says so, but an agent can ignore it, and one did:
// it folded an open source into its target and deleted the record. This guard holds the rule at
// runtime, against a snapshot aidd takes itself, and never against what the agent reports.
//
// The skill runs in directive mode, which never gets a worktree, so the run's store is the project
// itself. If skill runs are ever isolated, this guard needs a worktree half: evidence that outlives
// the checkout, and a check against the canonical copy for a finding reopened mid-run.

const consolidationSkillId = 'consolidate-features';

export type ConsolidationViolationKind =
	| 'completed-without-passing'
	| 'completed'
	| 'passing-without-completion'
	| 'removed'
	| 'unreadable-protected-record';

export interface FindingAtStart {
	bytes: Uint8Array;
	directory: string;
	passes: boolean;
	sha256: string;
	status: string | undefined;
	/** Its bytes did not load as a record when the run started: held as open, and not blamed on
	 * the run if it is still unreadable at the end. */
	unreadableAtStart: boolean;
}

export interface ConsolidationViolation {
	directory: string;
	kind: ConsolidationViolationKind;
	start: Omit<FindingAtStart, 'bytes'>;
}

/** Where the evidence bundle went: `path` once it was written and read back, else `failure`. */
export type ConsolidationEvidence = { failure: string } | { path: string };

export interface ConsolidationGuardState {
	evidence?: ConsolidationEvidence;
	findings: Map<string, FindingAtStart>;
	violations: ConsolidationViolation[];
}

function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function featureFile(projectDir: string, directory: string): string {
	return metadataPath(projectDir, 'features', directory, 'feature.json');
}

function isComplete(status: string | undefined, passes: boolean | undefined): boolean {
	return status === 'completed' && passes === true;
}

/** A consolidate-features skill run. Directive mode is required as well as the skill id: an
 * audit flag wins mode selection while the skill id survives, and that run executes the audit. */
export function isConsolidationRun(plan: RunPlan): boolean {
	return plan.mode === 'directive' && plan.prompt.skillId === consolidationSkillId;
}

/** Captured once, before the first dispatch, from the run's own store. Undefined for every run
 * that is not a consolidate-features skill run: nothing else is held to this rule. */
export async function captureConsolidationSnapshot(
	plan: RunPlan,
	store: AiddStore,
): Promise<ConsolidationGuardState | undefined> {
	if (!isConsolidationRun(plan)) return undefined;
	const findings = new Map<string, FindingAtStart>();
	for (const directory of await findingDirectories(store)) {
		const finding = await findingAtStart(store.projectDir, directory);
		if (finding !== undefined) findings.set(directory, finding);
	}
	return { findings, violations: [] };
}

/** Every finding directory at the start: the listed findings, plus the records that do not load
 * at all. A listing skips those, so for them the directory name alone says whether it is one. */
async function findingDirectories(store: AiddStore): Promise<string[]> {
	const listed = await store.listFeatures({ includeAudit: true });
	const unreadable = await store.listFeatureReadFailures();
	return [
		...listed.filter(isFinding).map((feature) => feature.directory ?? feature.id),
		...unreadable
			.map((failure) => failure.directory)
			.filter((directory) => isFinding({ directory, id: directory })),
	];
}

/** One read of the record: eligibility comes from the same bytes the bundle would preserve,
 * never from the listing, which may have read an earlier version of the file. A record gone by
 * the time it is read was not a finding at the start; any other read error stops the run. */
async function findingAtStart(
	projectDir: string,
	directory: string,
): Promise<FindingAtStart | undefined> {
	const bytes = await readFile(featureFile(projectDir, directory)).catch((error: unknown) => {
		if (featureRecordMissing(error)) return undefined;
		throw error;
	});
	if (bytes === undefined) return undefined;
	const record = parseRecord(bytes);
	if (record !== undefined && !isFinding({ ...record, directory })) return undefined;
	return {
		bytes,
		directory,
		passes: record?.passes === true,
		sha256: sha256(bytes),
		status: record?.status,
		unreadableAtStart: record === undefined,
	};
}

function isFinding(feature: Feature): boolean {
	return isAuditFinding(feature) || isRemediationFeature(feature);
}

/** The record these bytes hold, or undefined when they no longer parse as one: a finding caught
 * mid-write is then held as open, so it can never be folded on that evidence. */
function parseRecord(bytes: Uint8Array): Feature | undefined {
	try {
		const parsed = featureSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

function startOf(finding: FindingAtStart): Omit<FindingAtStart, 'bytes'> {
	return {
		directory: finding.directory,
		passes: finding.passes,
		sha256: finding.sha256,
		status: finding.status,
		unreadableAtStart: finding.unreadableAtStart,
	};
}

/** How an open (or non-passing) finding changed toward completion, if it did. */
function completionChange(
	finding: FindingAtStart,
	now: Feature,
): ConsolidationViolationKind | undefined {
	const completedNow = now.status === 'completed';
	const passingNow = now.passes === true;
	if (completedNow && passingNow) return 'completed';
	if (completedNow && finding.status !== 'completed') return 'completed-without-passing';
	if (passingNow && !finding.passes) return 'passing-without-completion';
	return undefined;
}

/** A finding that was not completed and passing at the start may be neither removed, broken nor
 * moved toward completion. One that was eligible may be folded away; that is the skill's job.
 * A protected record that exists but no longer loads drops out of every normal listing, so it
 * fails as its own kind rather than passing as present, unless it was already unreadable. */
function violationFor(
	finding: FindingAtStart,
	now: Feature | undefined,
	present: boolean,
): ConsolidationViolation | undefined {
	if (isComplete(finding.status, finding.passes)) return undefined;
	const start = startOf(finding);
	if (!present) return { directory: finding.directory, kind: 'removed', start };
	if (now === undefined) {
		if (finding.unreadableAtStart) return undefined;
		return { directory: finding.directory, kind: 'unreadable-protected-record', start };
	}
	const kind = completionChange(finding, now);
	return kind === undefined ? undefined : { directory: finding.directory, kind, start };
}

async function currentState(store: AiddStore): Promise<{
	features: Map<string, Feature>;
	unreadable: Set<string>;
}> {
	const features = new Map<string, Feature>();
	for (const feature of await store.listFeatures({ includeAudit: true })) {
		features.set(feature.directory ?? feature.id, feature);
	}
	const failures = await store.listFeatureReadFailures();
	return { features, unreadable: new Set(failures.map((failure) => failure.directory)) };
}

/** Compare the run's store with the snapshot and record each new violation, once per finding.
 * Idempotent, so every check point can call it. New violations are written to the evidence bundle
 * straight away, while the start bytes are still in memory. */
export async function checkConsolidation(
	acc: RunAccumulator,
	plan: RunPlan,
	store: AiddStore,
): Promise<void> {
	const state = acc.consolidationGuard;
	if (state === undefined) return;
	const known = new Set(state.violations.map((violation) => violation.directory));
	const { features, unreadable } = await currentState(store);
	const found: ConsolidationViolation[] = [];
	for (const finding of state.findings.values()) {
		if (known.has(finding.directory)) continue;
		const now = features.get(finding.directory);
		const present = now !== undefined || unreadable.has(finding.directory);
		const violation = violationFor(finding, now, present);
		if (violation !== undefined) found.push(violation);
	}
	if (found.length === 0) return;
	state.violations.push(...found);
	state.evidence = await writeConsolidationEvidence(acc.runId, plan, state);
}

export function consolidationViolated(acc: RunAccumulator): boolean {
	return (acc.consolidationGuard?.violations.length ?? 0) > 0;
}
