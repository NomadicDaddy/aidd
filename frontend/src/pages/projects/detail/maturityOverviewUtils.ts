import { default as CircleCheck } from 'lucide-react/dist/esm/icons/circle-check';
import { default as CircleDashed } from 'lucide-react/dist/esm/icons/circle-dashed';
import { default as CircleDot } from 'lucide-react/dist/esm/icons/circle-dot';

import type {
	MaturityArtifact,
	MaturityAuditEntry,
	MaturityNextAction,
	MaturityStage,
	MaturityStageStatus,
} from '../../../api/types.ts';
import type { Tone } from '../../../lib/tones.ts';

import { toneText } from '../../../lib/tones.ts';

export const STAGE_ICON_BY_STATUS: Record<MaturityStageStatus, typeof CircleCheck> = {
	complete: CircleCheck,
	empty: CircleDashed,
	partial: CircleDot,
};

// A partial stage is progress, not a warning: teal, as MaturityRing paints it, so the ring, the
// stage icon and its badge give one stage one colour.
export const STAGE_ICON_TONE: Record<MaturityStageStatus, string> = {
	complete: toneText.emerald,
	empty: toneText.neutral,
	partial: toneText.teal,
};

export const STAGE_BADGE_TONE: Record<MaturityStageStatus, Tone> = {
	complete: 'emerald',
	empty: 'neutral',
	partial: 'teal',
};

export function artifactTone(artifact: MaturityArtifact): Tone {
	if (artifact.status === 'fresh') return 'emerald';
	if (artifact.status === 'stale') return 'amber';
	if (artifact.status === 'skipped') return 'neutral';
	if (artifact.status === 'fail') return 'red';
	return artifact.required ? 'red' : 'neutral';
}

export function artifactStatusLabel(artifact: MaturityArtifact): string {
	if (artifact.status === 'missing' && !artifact.required) return 'optional';
	return artifact.status;
}

export function auditFreshnessTone(freshness: MaturityAuditEntry['freshness']): Tone {
	if (freshness === 'fresh') return 'emerald';
	if (freshness === 'stale') return 'amber';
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

/** The report date a row shows: the newest real report, or with no completion the newest file. */
export function auditReportDate(entry: MaturityAuditEntry): null | string {
	return entry.lastCompletion ? entry.lastReportAt : entry.latestReportFileAt;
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
