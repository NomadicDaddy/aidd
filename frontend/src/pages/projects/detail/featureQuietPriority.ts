import type { ProjectFeature } from '../../../api/types.ts';

/**
 * The priority the visible rows render neutral, so only the rows that differ from the norm carry a
 * tone.
 *
 * It is the priority most of the rows hold. Requiring every row to share it meant one P1 among
 * twelve P2s painted twelve amber chips down the page, a column of warnings for the ordinary case.
 * P1 is quieted only when every row is P1. Beside other priorities it keeps its red, since quieting
 * it would leave a lower priority as the only coloured chip.
 */
export function featureQuietPriority(
	features: readonly Pick<ProjectFeature, 'priority'>[],
): number | undefined {
	if (features.length < 2) return undefined;
	const counts = priorityCounts(features);
	if (counts === undefined) return undefined;
	for (const [priority, count] of counts) {
		if (count * 2 <= features.length) continue;
		if (priority <= 1 && count < features.length) return undefined;
		return priority;
	}
	return undefined;
}

/** How many rows hold each priority; undefined when any row has none to count. */
function priorityCounts(
	features: readonly Pick<ProjectFeature, 'priority'>[],
): Map<number, number> | undefined {
	const counts = new Map<number, number>();
	for (const { priority } of features) {
		if (typeof priority !== 'number') return undefined;
		counts.set(priority, (counts.get(priority) ?? 0) + 1);
	}
	return counts;
}
