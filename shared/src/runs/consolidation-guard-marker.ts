// Marker the orchestrator puts in a run's summary when the consolidation guard found a violation
// (cli/src/orchestrator/run/consolidation-guard-outcome.ts). The guard keeps a timeout's 124 or an
// interruption's own code beside its finding, so the exit code alone cannot say that a person
// must recover a finding; this marker can, whatever code the run ended with.
export const consolidationGuardMarker = 'consolidation_guard:';

export function hasConsolidationGuardMarker(summary: null | string | undefined): boolean {
	return (summary ?? '').includes(consolidationGuardMarker);
}
