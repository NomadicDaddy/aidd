import type {
	CompletedAheadOfVersion,
	CrossMilestoneViolation,
	MilestoneMove,
	MilestoneWarning,
} from 'aidd-shared/metadata/roadmap-milestones';

export type {
	CompletedAheadOfVersion,
	CrossMilestoneViolation,
	MilestoneMove,
	MilestoneWarning,
} from 'aidd-shared/metadata/roadmap-milestones';

export interface ProjectMilestoneDto {
	completed: number;
	/** Members the owner has set aside: out of `total`, shown beside the fraction. */
	deferred: number;
	description: null | string;
	featureDirectories: string[];
	name: string;
	priority: number;
	total: number;
}

/**
 * The editable milestone view. `ProjectMetadataDto`'s roadmap summary cannot stand in for it: that
 * one drops `description` and `priority`, which are exactly the fields this surface edits.
 */
export interface ProjectMilestonesViewDto {
	activeMilestone: null | string;
	/** Completed records placed later than they can have shipped (version-ahead.ts). No gate effect. */
	aheadOfVersion: CompletedAheadOfVersion[];
	gateBlocked: boolean;
	lifecycle: 'active' | 'locked' | 'lts';
	/** In `orderedMilestoneNames` order — the order the coding gate actually walks. */
	milestones: ProjectMilestoneDto[];
	unmappedFeatureDirectories: string[];
	violations: CrossMilestoneViolation[];
}

/**
 * Preview and apply return the same shape, so the confirm dialog renders one payload and the apply
 * is the identical request with `dryRun` cleared. `applied` is the only field that differs.
 */
export interface ProjectMilestonePlanDto {
	applied: boolean;
	moves: MilestoneMove[];
	view: ProjectMilestonesViewDto;
	violations: CrossMilestoneViolation[];
	warnings: MilestoneWarning[];
}

export interface MilestoneCreateInputDto {
	description?: string;
	dryRun?: boolean;
	name: string;
	position?: number;
}

export interface MilestoneUpdateInputDto {
	description?: string;
	dryRun?: boolean;
	name?: string;
	position?: number;
}

export interface MilestoneDeleteInputDto {
	dryRun?: boolean;
	targetMilestone?: string;
}

export interface MilestoneMergeInputDto {
	dryRun?: boolean;
	/** The preview's `planToken`; an apply without it, or with a stale one, is refused. */
	expectPlanToken?: string;
	milestones: string[];
	targetMilestone: string;
}

/**
 * A merge's preview and apply. `removedMilestones` comes from the plan, so the dialog lists what the
 * server will remove; `planToken` binds the apply to exactly what the preview showed.
 */
export interface ProjectMilestoneMergePlanDto extends ProjectMilestonePlanDto {
	planToken: string;
	removedMilestones: string[];
}
