import { default as CircleCheck } from 'lucide-react/dist/esm/icons/circle-check';
import { default as CircleDashed } from 'lucide-react/dist/esm/icons/circle-dashed';
import { default as CircleDot } from 'lucide-react/dist/esm/icons/circle-dot';

import type {
	MaturityArtifact,
	MaturityAuditEntry,
	MaturityCoverage,
	MaturityDetail,
	MaturityNextAction,
	MaturityStage,
	MaturityStageStatus,
	MaturityWaiver,
	MaturityWaiverKind,
} from '../../../api/types.ts';
import type { Tone } from '../../../lib/tones.ts';

export const STAGE_ICON_BY_STATUS: Record<MaturityStageStatus, typeof CircleCheck> = {
	complete: CircleCheck,
	empty: CircleDashed,
	partial: CircleDot,
};

/**
 * One tone for a stage's icon and badge. A partial stage is progress, not a warning, so it is
 * teal. A complete stage is settled, which deferrals, not-applicable rows and stale evidence also
 * do, so it takes emerald only when some required row applies and every one is fresh, the rule
 * isFullyMatured applies to the whole project. Otherwise "complete" reads in neutral.
 * @param stage The stage, with its rows.
 * @returns The stage's tone.
 */
export function stageTone(stage: MaturityStage): Tone {
	if (stage.status === 'partial') return 'teal';
	if (stage.status === 'empty') return 'neutral';
	const applicable = stage.artifacts.filter(
		(artifact) => artifact.required && artifact.status !== 'skipped',
	);
	const allFresh =
		applicable.length > 0 && applicable.every((artifact) => artifact.status === 'fresh');
	return allFresh ? 'emerald' : 'neutral';
}

export function artifactTone(artifact: MaturityArtifact): Tone {
	if (artifact.status === 'fresh') return 'emerald';
	if (artifact.status === 'stale') return 'amber';
	if (artifact.status === 'skipped' || artifact.status === 'deferred') return 'neutral';
	if (artifact.status === 'fail') return 'red';
	return artifact.required ? 'red' : 'neutral';
}

export function artifactStatusLabel(artifact: MaturityArtifact): string {
	if (artifact.status === 'missing' && !artifact.required) return 'optional';
	return artifact.status;
}

/** What each waiver kind does to the count, as the waive dialog and its toasts word it. */
export const WAIVER_KIND_COPY: Record<
	MaturityWaiverKind,
	{ hint: string; label: string; placeholder: string }
> = {
	deferred: {
		hint: 'Stays in coverage as uncovered, with your decision shown, and is not offered as the next step.',
		label: 'Deferred',
		placeholder: 'What was decided, and until when',
	},
	not_applicable: {
		hint: 'Not counted toward coverage. Your reason is shown.',
		label: 'Not applicable',
		placeholder: 'Why this never applies to the project',
	},
};

/** A waived row's recorded reason or decision, as the row shows it. */
export function waiverText(waiver: MaturityWaiver): string {
	if (waiver.kind === 'deferred') return `Deferred: ${waiver.text ?? 'no decision recorded'}`;
	return `Not applicable: ${waiver.text ?? 'no reason recorded'}`;
}

/** Every row the project has declared not applicable, by slug, across all stages. */
export function notApplicableSlugs(maturity: MaturityDetail | null): Set<string> {
	const slugs = new Set<string>();
	for (const stage of maturity?.stages ?? []) {
		for (const artifact of stage.artifacts) {
			if (artifact.status === 'skipped') slugs.add(artifact.slug);
		}
	}
	return slugs;
}

/**
 * A stage's count: covered of applicable, with its deferred and not-applicable rows named. A stage
 * whose every row is not applicable has nothing to count, which is not the same as no score.
 */
export function stageCountLabel(stage: MaturityStage): string {
	if (stage.required === 0) return 'none applicable';
	const parts = [`${String(stage.complete)}/${String(stage.required)}`];
	if (stage.deferred > 0) parts.push(`${String(stage.deferred)} deferred`);
	if (stage.notApplicable > 0) parts.push(`${String(stage.notApplicable)} N/A`);
	return parts.join(' · ');
}

/**
 * The counts behind a coverage figure, as the overview and the Audited stage show them. Stale is
 * always named beside fresh, so evidence that exists but is out of date never reads as current.
 * Deferred rows stay in the count, uncovered; rows not applicable are named apart, since they have
 * left it.
 */
export function coverageCountsLine(coverage: MaturityCoverage): string {
	const parts = [
		`${String(coverage.fresh)} fresh`,
		`${String(coverage.stale)} stale`,
		`${String(coverage.deferred)} deferred`,
		`${String(coverage.missing)} missing`,
	];
	if (coverage.notApplicable > 0) parts.push(`${String(coverage.notApplicable)} N/A`);
	return parts.join(' · ');
}

export function auditFreshnessTone(freshness: MaturityAuditEntry['freshness']): Tone {
	if (freshness === 'fresh') return 'emerald';
	if (freshness === 'stale') return 'amber';
	if (freshness === 'not_applicable') return 'neutral';
	return 'red';
}

export function auditFreshnessTitle(entry: MaturityAuditEntry): string | undefined {
	if (entry.staleReasons.length === 0) return undefined;
	const reasonLabels = entry.staleReasons.map((reason) => reason.replace(/_/g, ' ')).join(', ');
	const changeSummary = entry.changes
		? `${entry.changes.codeCommits} commits, ${entry.changes.sourceFiles} source files, ${entry.changes.sourceLines} changed lines`
		: 'code-change inspection unavailable';
	return `Stale because of ${reasonLabels}. ${changeSummary}.`;
}

export function describeAuditAgeDays(ageDays: null | number): null | string {
	if (ageDays === null || ageDays === undefined) return null;
	if (ageDays === 0) return '0 days old';
	if (ageDays === 1) return '1 day old';
	return `${ageDays} days old`;
}

/**
 * What a row says about the audit's own runs. Only a run ledger line naming the audit counts as a
 * completion; a report without one is "no recorded completion", never "never run", which would
 * contradict the report beside it.
 */
export function auditCompletionBadge(entry: MaturityAuditEntry): { label: string; tone: Tone } {
	const completion = entry.lastCompletion;
	if (completion) {
		const findings =
			completion.findings === 1 ? '1 finding' : `${completion.findings} findings`;
		return { label: `completed, ${findings}`, tone: 'emerald' };
	}
	if (entry.latestReportFileAt) return { label: 'no recorded completion', tone: 'amber' };
	return { label: 'never run', tone: 'neutral' };
}

export function nextActionLabel(action: MaturityNextAction): string {
	if (action.invocation === 'manual') return 'Open instructions';
	if (action.invocation === 'audit') return `Run audit: ${action.auditName ?? action.slug}`;
	if (action.invocation === 'skill') {
		return `Run skill: ${action.skillId ?? action.slug}`;
	}
	if (action.invocation === 'profile') return 'Create profile';
	// A project with no feature records gets them from re-intake; the step opens that card.
	if (action.invocation === 'feature') return 'Re-run intake';
	return `Run: ${action.command ?? action.slug}`;
}

/** Which icon the next-step button carries: copy, navigate (it opens a card) or play (it runs). */
export function nextActionIconKind(action: MaturityNextAction): 'copy' | 'navigate' | 'play' {
	if (action.invocation === 'manual') return 'copy';
	if (action.invocation === 'feature') return 'navigate';
	return 'play';
}

const STAGE_NEEDS_WORK: ReadonlySet<MaturityArtifact['status']> = new Set([
	'fail',
	'missing',
	'stale',
]);

/**
 * The line under an expanded stage's rows, or null for none. A stage whose required items still
 * need work never reads as all clear: it names the earlier stage that holds the overall next step,
 * or says nothing. "Nothing to run" is kept for a stage whose required items are all fresh or not
 * applicable. A deferred item is neither, so it gets no line.
 */
export function stageHint(
	stage: MaturityStage,
	nextActionStage: MaturityStage | undefined,
): null | string {
	if (stage.status === 'complete') return null;
	if (nextActionStage?.id === stage.id) return null;
	const required = stage.artifacts.filter((artifact) => artifact.required);
	if (required.some((artifact) => STAGE_NEEDS_WORK.has(artifact.status))) {
		return earlierStepHint(stage, nextActionStage);
	}
	const settled = required.every(
		(artifact) => artifact.status === 'fresh' || artifact.status === 'skipped',
	);
	return settled ? 'Nothing to run — all required artifacts are complete or marked N/A.' : null;
}

/** Names the stage holding the next step, using its heading text, only when it comes earlier. */
function earlierStepHint(
	stage: MaturityStage,
	nextActionStage: MaturityStage | undefined,
): null | string {
	if (!nextActionStage || nextActionStage.order >= stage.order) return null;
	return `The next step is in ${nextActionStage.order}. ${nextActionStage.label}.`;
}

/**
 * The stage an action belongs to, named only when it isn't the current stage, so a step from an
 * earlier stage says where it comes from.
 */
export function actionStageLabel(
	action: MaturityNextAction,
	currentStageId: null | string,
	stages: readonly MaturityStage[],
): null | string {
	if (action.stageId === currentStageId) return null;
	return stages.find((stage) => stage.id === action.stageId)?.label ?? action.stageId;
}
