import { reapRunFeatureLeases } from 'aidd-shared/metadata/feature-leases';

import { webLogger } from '../../logger.ts';

/**
 * Releases the feature leases of a run the web believes dead, and logs what happened. A hard
 * process death skips in-process release, so this is the release of record for such a run. The
 * lease module removes only claims whose own holder is definitively gone. So if the web misjudged a
 * live run, its claims are kept, never deleted, and logged here as "holder may be alive".
 * @param projectPath - The run's project.
 * @param runId - The run believed dead.
 * @param label - How the log names the run, such as "dead run" or "stale run".
 */
export async function reapAndLogRunLeases(
	projectPath: string,
	runId: string,
	label: string,
): Promise<void> {
	const { kept, removed } = await reapRunFeatureLeases(projectPath, runId);
	if (removed > 0)
		webLogger.warn({ count: removed, runId }, `Reaped feature leases held by ${label}`);
	if (kept.length > 0) {
		webLogger.warn(
			{ kept: kept.map(({ featureId, pid }) => ({ featureId, pid })), runId },
			'Kept feature leases: holder may be alive',
		);
	}
}
