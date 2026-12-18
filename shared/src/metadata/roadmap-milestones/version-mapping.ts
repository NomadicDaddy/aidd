import type { Feature } from '../features.ts';
import type { Roadmap } from '../roadmap.ts';
import type { MilestoneMove } from './types.ts';

import { featureNodeId } from '../features.ts';
import { orderedMilestoneNames } from '../roadmap.ts';

export interface VersionBound {
	major: number;
	minor: number;
	patch: number;
}

/**
 * Version-named milestones double as version range bounds: `v<major>.<minor>` (the shape
 * `computeNextMilestoneName` emits) and `v<major>.<minor>.<patch>`, the two forms the fleet's
 * milestone rule allows besides `MVP` (Phillip #39003; its `Deferred` bucket is retired, #60460).
 * `v1.1` is the bound 1.1.0, so `v1.1.1` sits above it. Anything else, such as `MVP` or a
 * misnamed milestone, is not a bound: it can still
 * receive pre-first-version features as the first milestone, but never participates in range math.
 */
export function parseMilestoneVersionBound(name: string): null | VersionBound {
	const match = /^v(\d+)\.(\d+)(?:\.(\d+))?$/.exec(name);
	if (!match) return null;
	return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3] ?? 0) };
}

/** Accepts `1.4.1`, `v1.4.1`, `1.4`, prerelease/build suffixes. A missing patch reads as 0; the
 *  suffix is ignored, so `1.999.3` still compares below `2.0`. */
export function parseShippedVersion(value: string): null | VersionBound {
	const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/.exec(value.trim());
	if (!match) return null;
	return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3] ?? 0) };
}

export function compareBounds(a: VersionBound, b: VersionBound): number {
	return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function versionBounds(roadmap: Roadmap): { bound: VersionBound; name: string }[] {
	return orderedMilestoneNames(roadmap)
		.map((name) => ({ bound: parseMilestoneVersionBound(name), name }))
		.filter((entry): entry is { bound: VersionBound; name: string } => entry.bound !== null)
		.sort((a, b) => compareBounds(a.bound, b.bound));
}

/**
 * Whether `version` sits below every version-named milestone. Such a version has no bound of its
 * own: `milestoneForShippedVersion` falls back to the first milestone, which is right for seeding a
 * feature with no valid mapping, but must not pull a feature that already has one. With an interim
 * release milestone ahead of an earlier one (smokestack's v0.7 before v1.0), or MVP before a planned
 * v1.0, that pull moved work shipped in an older version into the wrong release (#39045).
 */
function belowEveryBound(roadmap: Roadmap, version: string): boolean {
	const shipped = parseShippedVersion(version);
	const lowest = versionBounds(roadmap)[0];
	return shipped !== null && lowest !== undefined && compareBounds(shipped, lowest.bound) < 0;
}

/**
 * The milestone whose version range contains `shippedVersion`: the greatest version-named bound at
 * or below it, so the last milestone is open-ended upward. Below every bound falls into the first
 * milestone in priority order (the MVP-style bucket, whatever its name). Null — meaning "no
 * opinion, leave the mapping alone" — when the version is unparseable or the roadmap has no
 * version-named milestones at all.
 */
export function milestoneForShippedVersion(
	roadmap: Roadmap,
	shippedVersion: string,
): null | string {
	const shipped = parseShippedVersion(shippedVersion);
	if (shipped === null) return null;
	const ordered = orderedMilestoneNames(roadmap);
	const bounds = versionBounds(roadmap);
	if (bounds.length === 0) return null;
	let target: null | string = null;
	for (const entry of bounds) {
		if (compareBounds(entry.bound, shipped) > 0) break;
		target = entry.name;
	}
	return target ?? ordered[0] ?? null;
}

/**
 * Completed features are history: they belong in the milestone matching the version they actually
 * shipped in, not wherever intake happened to file them (audit findings land in the "active"
 * milestone, which drifts past the real version line once earlier milestones finish). Only
 * completed features are considered — incomplete work is planning, and re-homing it is the
 * dependency pass's job, which deliberately never pulls features earlier.
 *
 * Moves only ever pull a feature BACK from a milestone ahead of its shipped version, never push it
 * forward out of an earlier one. `shippedVersion` records the release that first delivered the
 * feature, and a later revision only adds a note (Steward #73604), so an MVP feature touched again
 * in 1.4 still belongs to MVP. A mapping pointing at no known milestone has no position to respect
 * and is seeded outright.
 *
 * A completed feature with no `shippedVersion` is left alone. aidd does not guess the release a
 * feature shipped in: neither package.json nor the newest tag says which release completed a given
 * record, and work finished after a tag would be filed under an older release (Roger #39117).
 * `document-changes` stamps `shippedVersion` on the records a shipped merge first delivers.
 */
export function reconcileShippedPlacement(roadmap: Roadmap, features: Feature[]): MilestoneMove[] {
	const seedMoves: MilestoneMove[] = [];
	const rank = new Map(orderedMilestoneNames(roadmap).map((name, index) => [name, index]));
	for (const feature of features) {
		if (feature.status !== 'completed') continue;
		const directory = featureNodeId(feature);
		const effective = feature.shippedVersion;
		if (effective === undefined) continue;
		const target = milestoneForShippedVersion(roadmap, effective);
		if (target === null) continue;
		const current = roadmap.features[directory]?.milestone ?? null;
		if (current === target) continue;
		// Below every bound there is no version milestone to pull back to: a valid mapping stays.
		if (current !== null && rank.has(current) && belowEveryBound(roadmap, effective)) continue;
		const currentRank = current === null ? undefined : rank.get(current);
		const targetRank = rank.get(target);
		if (currentRank !== undefined && targetRank !== undefined && targetRank >= currentRank) {
			continue;
		}
		seedMoves.push({
			featureDirectory: directory,
			from: current,
			reason: 'shipped-version',
			to: target,
		});
	}
	return seedMoves;
}

/** Roadmap with one feature remapped; everything else untouched. */
export function withFeatureMilestone(
	roadmap: Roadmap,
	directory: string,
	milestone: string,
): Roadmap {
	return {
		...roadmap,
		features: {
			...roadmap.features,
			[directory]: { ...(roadmap.features[directory] ?? {}), milestone },
		},
	};
}

/**
 * The seeds for a delete or merge: each record its cascade moves, sent to the surviving milestone
 * whose version range holds its shipped version when that is earlier than the target, and to the
 * target otherwise. A record shipped in a removed milestone's own releases so goes to an earlier
 * surviving milestone only when that one's range covers the version. The shipped destinations are
 * worked out on a roadmap where the moved records already sit in the target, because that is where
 * the cascade would put them, but each seed keeps the record's real source as `from`. Completed
 * records misplaced elsewhere are not the cascade's business (Morticia #102359, Roger #102362).
 */
export function cascadeWithShippedPlacement(
	survivors: Roadmap,
	features: Feature[],
	cascade: Map<string, MilestoneMove>,
	target: string,
): MilestoneMove[] {
	let remapped = survivors;
	for (const directory of cascade.keys()) {
		remapped = withFeatureMilestone(remapped, directory, target);
	}
	const seeds = new Map(cascade);
	for (const move of reconcileShippedPlacement(remapped, features)) {
		const source = cascade.get(move.featureDirectory);
		if (source !== undefined) seeds.set(move.featureDirectory, { ...move, from: source.from });
	}
	return [...seeds.values()];
}

/**
 * The store-write variant of the same rule: the milestone a completed, version-stamped feature
 * should occupy, or null when the current mapping already agrees, sits earlier (pull-back only —
 * see reconcileShippedPlacement), or the rule has no opinion.
 */
export function shippedMilestoneOverride(roadmap: Roadmap, feature: Feature): null | string {
	if (feature.status !== 'completed' || feature.shippedVersion === undefined) return null;
	const target = milestoneForShippedVersion(roadmap, feature.shippedVersion);
	if (target === null || roadmap.milestones[target] === undefined) return null;
	const ordered = orderedMilestoneNames(roadmap);
	const current = roadmap.features[featureNodeId(feature)]?.milestone;
	const currentRank = current === undefined ? -1 : ordered.indexOf(current);
	if (currentRank !== -1 && belowEveryBound(roadmap, feature.shippedVersion)) return null;
	const targetRank = ordered.indexOf(target);
	return currentRank !== -1 && targetRank >= currentRank ? null : target;
}
