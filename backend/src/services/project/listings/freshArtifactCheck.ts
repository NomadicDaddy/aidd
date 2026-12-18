import { metadataPath } from 'aidd-shared/metadata/paths';
import {
	type ArtifactCheckResult,
	computeArtifactCheck,
	runArtifactCheck,
} from 'aidd-shared/metadata/store/artifacts';

import type { ProjectArtifactCheckSummary, ProjectSummaryDto } from '../../../types.ts';

export interface FreshArtifactCheck {
	health: ProjectSummaryDto['artifactHealth'];
	raw: ArtifactCheckResult;
	summary: ProjectArtifactCheckSummary;
}

/**
 * Checks a project's artifacts on disk now. The projects list and the project detail both pass
 * this to maturity, so a project shows one coverage figure everywhere. The list used to read the
 * cached `.artifacts-check.json` instead, which is absent or old until a detail view or
 * `aidd --check-artifacts` rewrites it, so the list showed its own, lower figure.
 * @param projectDir The project root.
 * @param options How to run the check.
 * @param options.write Rewrite the cache file, as the detail view does. The list never writes: a
 *   listing must not change the project, and the file is part of the listing's cache key.
 * @returns The check and its health, or undefined when the check could not run.
 */
export async function runFreshArtifactCheck(
	projectDir: string,
	options: { write: boolean },
): Promise<FreshArtifactCheck | undefined> {
	const check = options.write ? runArtifactCheck : computeArtifactCheck;
	let raw: ArtifactCheckResult;
	try {
		raw = await check(projectDir, metadataPath(projectDir));
	} catch {
		return undefined;
	}
	return {
		health: artifactHealthOf(raw.summary),
		raw,
		summary: {
			artifacts: raw.artifacts,
			checkedAt: raw.checkedAt,
			staleThresholdDays: raw.staleThresholdDays,
			summary: raw.summary,
		},
	};
}

/**
 * A check's overall health: missing beats stale, and stale beats fresh.
 * @param summary The check's counts.
 * @returns The health the list and the detail both show.
 */
export function artifactHealthOf(
	summary: ProjectArtifactCheckSummary['summary'],
): ProjectSummaryDto['artifactHealth'] {
	if (summary.requiredMissing > 0) return 'missing';
	if (summary.stale > 0) return 'stale';
	return 'fresh';
}
