import type { Feature } from '../features.ts';
import type { Roadmap } from '../roadmap.ts';

import { featureNodeId } from '../features.ts';
import {
	compareBounds,
	parseMilestoneVersionBound,
	parseShippedVersion,
	shippedMilestoneOverride,
	type VersionBound,
} from './version-mapping.ts';

/**
 * A completed record placed later than the release it can have shipped in. Under Convention A
 * (Phillip #34088) a completed record sits in the milestone it shipped in. Work done ahead of plan
 * stays where it was planned unless someone moves it: summon at 1.1.1 kept completed records in
 * v1.2 and v1.7 (#55973), and deeper at 0.1.0 kept 57 in v1.0 to v2.0 (#55984). Neither the
 * coding gate nor the dependency check sees it, so it is reported here, as a warning only.
 */
export interface CompletedAheadOfVersion {
	appVersion: null | string;
	/** Where the record belongs: the milestone its shippedVersion maps to, or null when unstamped. */
	expectedMilestone: null | string;
	featureDirectory: string;
	milestone: string;
	shippedVersion: null | string;
}

/**
 * Completed records sitting ahead of where they can have shipped. A stamped record is judged by its
 * own shippedVersion, through the same pull-back rule the store applies on write
 * (shippedMilestoneOverride), so it is never asked to move forward. An unstamped one is judged
 * against the app's own version: its milestone's v<major>.<minor> bound must not be above it. MVP,
 * Deferred and other unversioned milestones, an app that declares no version, and unfinished
 * records are never reported.
 * @param roadmap The project's roadmap.
 * @param features Every loaded feature.
 * @param appVersion The app's declared version (app-version.ts), or null.
 * @returns The misplaced records, sorted by directory.
 */
export function findCompletedAheadOfAppVersion(
	roadmap: Roadmap,
	features: Feature[],
	appVersion: null | string,
): CompletedAheadOfVersion[] {
	const app = appVersion === null ? null : parseShippedVersion(appVersion);
	return features
		.map((feature) => placementFinding(roadmap, feature, appVersion, app))
		.filter((entry): entry is CompletedAheadOfVersion => entry !== null)
		.sort((a, b) => a.featureDirectory.localeCompare(b.featureDirectory));
}

/** One completed, mapped record's finding, or null when it sits where it can have shipped. */
function placementFinding(
	roadmap: Roadmap,
	feature: Feature,
	appVersion: null | string,
	app: null | VersionBound,
): CompletedAheadOfVersion | null {
	const placed = completedPlacement(roadmap, feature);
	if (placed === null) return null;
	const { featureDirectory, milestone } = placed;
	const shippedVersion = feature.shippedVersion ?? null;
	const expectedMilestone =
		shippedVersion === null ? null : shippedMilestoneOverride(roadmap, feature);
	const misplaced =
		shippedVersion === null ? milestoneAboveApp(milestone, app) : expectedMilestone !== null;
	if (!misplaced) return null;
	return { appVersion, expectedMilestone, featureDirectory, milestone, shippedVersion };
}

/** A completed record's directory and its defined milestone, or null for anything else. */
function completedPlacement(
	roadmap: Roadmap,
	feature: Feature,
): { featureDirectory: string; milestone: string } | null {
	if (feature.status !== 'completed') return null;
	const featureDirectory = featureNodeId(feature);
	const milestone = roadmap.features[featureDirectory]?.milestone;
	if (milestone === undefined || roadmap.milestones[milestone] === undefined) return null;
	return { featureDirectory, milestone };
}

/** Whether a milestone's v<major>.<minor> bound is above the app's version; never for MVP and the like. */
function milestoneAboveApp(milestone: string, app: null | VersionBound): boolean {
	const bound = parseMilestoneVersionBound(milestone);
	return app !== null && bound !== null && compareBounds(bound, app) > 0;
}

/**
 * The check-features wording for one misplaced record: what is wrong and the fix Convention A asks.
 * @param entry A record findCompletedAheadOfAppVersion reported.
 * @returns The warning message.
 */
export function describeCompletedAheadOfVersion(entry: CompletedAheadOfVersion): string {
	if (entry.expectedMilestone !== null && entry.shippedVersion !== null) {
		return `Completed record shipped in ${entry.shippedVersion} sits in milestone '${entry.milestone}'; it belongs in '${entry.expectedMilestone}' (Convention A, #34088)`;
	}
	return `Completed record sits in milestone '${entry.milestone}', above the app's version ${entry.appVersion ?? 'unknown'}, with no shippedVersion: stamp the version it shipped in and move it back to that version's milestone (Convention A, #34088)`;
}
