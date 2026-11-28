import { destroyedLeasedFeatureMarker } from 'aidd-shared/runs/outcome';

import type { RunAccumulator } from './types.ts';

import { scenarioCatalogSummaryPart } from './scenario-catalog-guard.ts';

/**
 * The run-summary parts for damage a post-iteration guard found. The offending run is usually a
 * single-iteration directive whose carryover note is never drained, so the run summary is the only
 * channel that reaches the operator and the ledger.
 */
export function runEndGuardFindings(acc: RunAccumulator): string[] {
	const parts: string[] = [];
	if (acc.destroyedLeasedFeatures.length > 0) {
		const destroyed = acc.destroyedLeasedFeatures
			.map((lease) => `${lease.featureId} (held by ${lease.runId})`)
			.join(', ');
		parts.push(
			`${destroyedLeasedFeatureMarker} this run deleted ${acc.destroyedLeasedFeatures.length} feature record(s) claimed by another live run: ${destroyed}`,
		);
		console.error(
			`[feature-lease] this run deleted ${acc.destroyedLeasedFeatures.length} feature record(s) another live run was working on: ${destroyed} — restore them from git history.`,
		);
	}
	const scenarios = scenarioCatalogSummaryPart(acc);
	if (scenarios !== undefined) parts.push(scenarios);
	return parts;
}
