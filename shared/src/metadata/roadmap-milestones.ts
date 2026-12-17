export {
	findCrossMilestoneViolations,
	normalizeMilestonePriorities,
} from './roadmap-milestones/graph.ts';
export { type MilestoneMergePlan, planMilestoneMerge } from './roadmap-milestones/merge.ts';
export {
	MilestoneOperationError,
	planMilestoneCreate,
	planMilestoneDelete,
	planMilestoneReassign,
	planMilestoneUpdate,
} from './roadmap-milestones/operations.ts';
export {
	type CrossMilestoneViolation,
	type MilestoneMove,
	type MilestoneMoveReason,
	type MilestonePlan,
	type MilestoneWarning,
	type MilestoneWarningCode,
} from './roadmap-milestones/types.ts';
export {
	type CompletedAheadOfVersion,
	findCompletedAheadOfAppVersion,
} from './roadmap-milestones/version-ahead.ts';
export {
	milestoneForShippedVersion,
	reconcileShippedPlacement,
} from './roadmap-milestones/version-mapping.ts';
