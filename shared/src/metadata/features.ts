export {
	buildFeatureNeighborhood,
	type FeatureGraphNode,
	type FeatureNeighborhood,
	featureNeighborhoodSchema,
	featureNodeId,
	findDanglingDependencies,
	findDependencyCycles,
} from './features/graph.ts';
export {
	classifyFeatureStatusType,
	dependenciesAreSatisfied,
	featureMatchesQuery,
	isAuditFinding,
	isFeatureDeferred,
	isFeatureOutstanding,
	isRemediationFeature,
	selectFeatureCandidates,
	selectNextFeature,
	summarizeFeatures,
	unsatisfiedDependencies,
} from './features/query.ts';
export {
	awaitingAcceptanceInstead,
	FEATURE_STATUSES,
	heldWaitsOn,
	isFeatureParked,
	isValidFeatureStatus,
	PARKED_FEATURE_STATUSES,
	parkWaitsOn,
} from './features/statuses.ts';
export {
	buildDependencyTopology,
	type FeatureDependencyTopology,
	featureDependencyTopologySchema,
} from './features/topology.ts';
export {
	type Feature,
	type FeatureParkKind,
	type FeatureQuery,
	featureSchema,
	type FeatureSelectionOptions,
	type FeatureStats,
	type FeatureValidationResult,
	type GateBlockingContext,
	HELD_FOR_REVIEW_PARK_KIND,
	type HeldBlockingContext,
	heldForReview,
} from './features/types.ts';
export { validateFeatureCollection, validateFeatureContract } from './features/validation.ts';
