/**
 * Evidence coverage: what the maturity figure counts. A required row is covered when it has
 * evidence, fresh or stale. A not-applicable row leaves the denominator. A deferred row stays in it
 * uncovered, so a deferral never reads as evidence (Jeb's maturity review, recommendation 2).
 *
 * Stage progress is a different question: a stage is done when each required row is covered or
 * decided, so a deliberate deferral neither holds its stage open nor returns as the next action.
 */
import type {
	MaturityArtifactDto,
	MaturityArtifactStatus,
	MaturityCoverageDto,
	MaturityStageStatus,
} from '../../types.ts';

/** Covered (fresh or stale) or decided (not applicable or deferred): nothing left to do. */
const SETTLED: ReadonlySet<MaturityArtifactStatus> = new Set([
	'deferred',
	'fresh',
	'skipped',
	'stale',
]);

/**
 * The coverage counts over a set of rows' required ones.
 * @param artifacts The rows.
 * @returns The counts.
 */
export function coverageOf(artifacts: readonly MaturityArtifactDto[]): MaturityCoverageDto {
	const required = artifacts.filter((artifact) => artifact.required);
	const count = (status: MaturityArtifactStatus): number =>
		required.filter((artifact) => artifact.status === status).length;
	const notApplicable = count('skipped');
	const fresh = count('fresh');
	const stale = count('stale');
	const deferred = count('deferred');
	const applicable = required.length - notApplicable;
	return {
		applicable,
		covered: fresh + stale,
		deferred,
		fresh,
		missing: applicable - fresh - stale - deferred,
		notApplicable,
		stale,
	};
}

/**
 * No rows counted: the figure a score that was never computed carries.
 * @returns All counts at zero.
 */
export function emptyCoverage(): MaturityCoverageDto {
	return {
		applicable: 0,
		covered: 0,
		deferred: 0,
		fresh: 0,
		missing: 0,
		notApplicable: 0,
		stale: 0,
	};
}

/**
 * Adds coverage counts together, for the project figure across its stages.
 * @param parts The counts to add.
 * @returns Their sum.
 */
export function sumCoverage(parts: readonly MaturityCoverageDto[]): MaturityCoverageDto {
	const total = emptyCoverage();
	for (const part of parts) {
		for (const key of Object.keys(total) as (keyof MaturityCoverageDto)[]) {
			total[key] += part[key];
		}
	}
	return total;
}

/**
 * The coverage figure as a whole percent; with nothing applicable there is nothing uncovered.
 * @param coverage The counts.
 * @returns The percent.
 */
export function coveragePercent(coverage: MaturityCoverageDto): number {
	if (coverage.applicable === 0) return 100;
	return Math.round((coverage.covered / coverage.applicable) * 100);
}

/**
 * Where a stage stands: complete when every required row is covered or decided, empty when none is.
 * @param artifacts The stage's rows.
 * @returns The stage status.
 */
export function stageStatusOf(artifacts: readonly MaturityArtifactDto[]): MaturityStageStatus {
	const required = artifacts.filter((artifact) => artifact.required);
	if (required.length === 0) return 'complete';
	const settled = required.filter((artifact) => SETTLED.has(artifact.status)).length;
	if (settled === required.length) return 'complete';
	if (settled === 0) return 'empty';
	return 'partial';
}
