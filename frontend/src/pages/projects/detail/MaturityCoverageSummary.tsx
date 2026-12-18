import type { MaturityCoverage, MaturityDetail } from '../../../api/types.ts';

import { coverageFraction } from '../../../lib/maturityState.ts';
import { microLabelClass } from '../../../lib/typography.ts';

/**
 * The counts behind a coverage figure. Stale is always named beside fresh, so evidence that exists
 * but is out of date never reads as current; waived is the deferred rows, which stay uncovered.
 */
function countsLine(coverage: MaturityCoverage): string {
	const parts = [
		`${String(coverage.fresh)} fresh`,
		`${String(coverage.stale)} stale`,
		`${String(coverage.deferred)} waived`,
		`${String(coverage.missing)} missing`,
	];
	if (coverage.notApplicable > 0) parts.push(`${String(coverage.notApplicable)} N/A`);
	return parts.join(' · ');
}

function Row({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex flex-col items-center">
			<dt className={`text-muted-foreground ${microLabelClass}`}>{label}</dt>
			<dd className="text-xs text-foreground tabular-nums">{value}</dd>
		</div>
	);
}

/**
 * What the ring counts, and what it doesn't: evidence coverage with its numerator and denominator,
 * the evidence and audit states behind it, and delivery beside it rather than inside it.
 */
export function MaturityCoverageSummary({ maturity }: { maturity: MaturityDetail }) {
	if (maturity.state === 'unavailable') return null;
	return (
		<dl aria-label="Evidence coverage" className="space-y-1.5 text-center">
			<Row label="Evidence coverage" value={coverageFraction(maturity)} />
			<Row label="Evidence" value={countsLine(maturity.coverage)} />
			<Row label="Audits" value={countsLine(maturity.auditCoverage)} />
			<Row label="Features" value={featuresLine(maturity.features)} />
		</dl>
	);
}

// Passing of all records, and how many are still open. With no records there is nothing to divide.
function featuresLine({ open, passing, total }: MaturityDetail['features']): string {
	if (total === 0) return 'none recorded';
	return `${String(passing)}/${String(total)} passing · ${String(open)} open`;
}
