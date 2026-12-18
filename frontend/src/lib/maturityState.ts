import type { MaturityBadge } from '../api/types/maturity.ts';

/**
 * The one label every maturity surface shows for a badge's state. A complete ladder and an
 * uncomputed score both have no current stage, so the label comes from `state`, never from a null
 * stage or a percent.
 * @param maturity The badge's state and first-gap stage label.
 * @returns "Checklist complete", "First gap: {stage}" or "Unavailable".
 */
export function maturityStateLabel(
	maturity: Pick<MaturityBadge, 'currentStageLabel' | 'state'>,
): string {
	switch (maturity.state) {
		case 'complete':
			return 'Checklist complete';
		case 'gap':
			return `First gap: ${maturity.currentStageLabel ?? 'unknown stage'}`;
		case 'unavailable':
			return 'Unavailable';
	}
}

/**
 * A maturity ring's accessible name, saying what the figure counts: evidence coverage, with its
 * numerator and denominator. Only when a score was computed, since an unavailable score's figures
 * are defaults, not a reading.
 * @param name The project name the ring belongs to.
 * @param maturity The badge's state, percent and coverage counts.
 * @returns The ring's aria label.
 */
export function maturityRingLabel(
	name: string,
	maturity: Pick<MaturityBadge, 'coverage' | 'percent' | 'state'>,
): string {
	if (maturity.state === 'unavailable') return `${name} evidence coverage unavailable`;
	const { applicable, covered } = maturity.coverage;
	return `${name} evidence coverage ${String(covered)} of ${String(applicable)} (${String(maturity.percent)}%)`;
}

/**
 * Evidence coverage as a fraction, or "none applicable" when no required row applies, which is a
 * reading of its own and not the same as a score that was never computed.
 * @param maturity The badge's coverage counts.
 * @returns "covered/applicable" or "none applicable".
 */
export function coverageFraction(maturity: Pick<MaturityBadge, 'coverage'>): string {
	const { applicable, covered } = maturity.coverage;
	if (applicable === 0) return 'none applicable';
	return `${String(covered)}/${String(applicable)}`;
}

/**
 * Whether a project may read as fully matured. A complete checklist is every stage settled, which
 * deferrals and stale evidence also allow, so this needs more: something applies, and every
 * applicable item is fresh. The overview's badge and the fleet card's chip both go green on it.
 * @param maturity The badge's state and coverage counts.
 * @returns True only for a complete checklist whose applicable evidence is all fresh.
 */
export function isFullyMatured(maturity: Pick<MaturityBadge, 'coverage' | 'state'>): boolean {
	const { applicable, fresh } = maturity.coverage;
	return maturity.state === 'complete' && applicable > 0 && fresh === applicable;
}
