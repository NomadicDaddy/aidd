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
 * A maturity ring's accessible name: a percent only when a score was computed, since an
 * unavailable score's percent is 0 by default, not a reading.
 * @param name The project name the ring belongs to.
 * @param maturity The badge's state and percent.
 * @returns The ring's aria label.
 */
export function maturityRingLabel(
	name: string,
	maturity: Pick<MaturityBadge, 'percent' | 'state'>,
): string {
	if (maturity.state === 'unavailable') return `${name} maturity unavailable`;
	return `${name} maturity ${String(maturity.percent)}%`;
}
