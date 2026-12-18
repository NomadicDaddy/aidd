import { MATURITY_INVOCATIONS } from 'aidd-shared/metadata/maturity';

import type {
	MaturityArtifactDto,
	MaturityAuditEntryDto,
	MaturityNextActionDto,
	MaturityStageDto,
} from '../../types.ts';

function auditAction(stage: MaturityStageDto, entry: MaturityAuditEntryDto): MaturityNextActionDto {
	return {
		auditName: entry.auditName,
		invocation: 'audit',
		slug: `audit:${entry.auditName}`,
		stageId: stage.id,
	};
}

// The action that produces or refreshes one artifact of a stage.
function artifactAction(
	stage: MaturityStageDto,
	target: MaturityArtifactDto,
): MaturityNextActionDto {
	const definition = MATURITY_INVOCATIONS[target.slug];
	if (!definition) return { invocation: 'manual', slug: target.slug, stageId: stage.id };
	switch (definition.kind) {
		case 'audit':
			return { invocation: 'audit', slug: target.slug, stageId: stage.id };
		case 'feature':
			return { invocation: 'feature', slug: target.slug, stageId: stage.id };
		case 'manual':
			return {
				hint: definition.hint,
				invocation: 'manual',
				slug: target.slug,
				stageId: stage.id,
				target: definition.target,
			};
		case 'profile':
			return {
				hint: 'Create .aidd/project-profile.json from the inferred project profile.',
				invocation: 'profile',
				slug: target.slug,
				stageId: stage.id,
			};
		case 'skill':
			return {
				command: `${definition.skillId}${definition.args ? ` ${definition.args}` : ''}`,
				invocation: 'skill',
				...(definition.args ? { args: definition.args } : {}),
				...(definition.postScript ? { postScript: definition.postScript } : {}),
				skillId: definition.skillId,
				slug: target.slug,
				stageId: stage.id,
			};
	}
}

// An audit row owes work only when no waiver covers it: a not-applicable or deferred audit is the
// operator's decision, and an action offering it again would argue with that decision.
function auditOwes(
	entry: MaturityAuditEntryDto,
	freshness: MaturityAuditEntryDto['freshness'],
): boolean {
	return !entry.skipped && !entry.deferred && entry.freshness === freshness;
}

/**
 * The current stage's first gap: a missing item before a stale one. The audited stage reads its
 * audit rows, every other stage its required artifacts.
 * @param stage The first incomplete stage.
 * @param auditEntries The project's applicable audit rows.
 * @returns The one action the overview offers first, or null when the stage has no gap to act on.
 */
export function buildNextAction(
	stage: MaturityStageDto,
	auditEntries: MaturityAuditEntryDto[],
): MaturityNextActionDto | null {
	if (stage.id === 'audited') {
		const target =
			auditEntries.find((entry) => auditOwes(entry, 'missing')) ??
			auditEntries.find((entry) => auditOwes(entry, 'stale'));
		return target ? auditAction(stage, target) : null;
	}
	const target =
		stage.artifacts.find((a) => a.required && a.status === 'missing') ??
		stage.artifacts.find((a) => a.required && a.status === 'stale');
	return target ? artifactAction(stage, target) : null;
}

/**
 * Every stale item in every stage, in stage order. A stale item still counts toward its stage's
 * coverage, so the next action stops naming it once its stage is otherwise complete; this list
 * keeps refresh work in view at full coverage as well as during a gap.
 * @param stages Every stage of the maturity model, in order.
 * @param auditEntries The project's applicable audit rows.
 * @returns One refresh action per stale audit row or stale required artifact.
 */
export function buildRefreshActions(
	stages: readonly MaturityStageDto[],
	auditEntries: readonly MaturityAuditEntryDto[],
): MaturityNextActionDto[] {
	return stages.flatMap((stage) =>
		stage.id === 'audited'
			? staleAuditActions(stage, auditEntries)
			: staleArtifactActions(stage),
	);
}

function staleAuditActions(
	stage: MaturityStageDto,
	auditEntries: readonly MaturityAuditEntryDto[],
): MaturityNextActionDto[] {
	return auditEntries
		.filter((entry) => auditOwes(entry, 'stale'))
		.map((entry) => auditAction(stage, entry));
}

function staleArtifactActions(stage: MaturityStageDto): MaturityNextActionDto[] {
	return stage.artifacts
		.filter((artifact) => artifact.required && artifact.status === 'stale')
		.map((artifact) => artifactAction(stage, artifact));
}
