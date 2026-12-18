import type { RawRunLedgerEntry } from '../projectMetadata/iterationParseHelpers.ts';

/** An audit's newest recorded completion: the run that completed it and the findings it recorded. */
export interface AuditCompletion {
	findings: number;
	finishedAt: null | string;
	runId: null | string;
}

function ledgerTime(entry: RawRunLedgerEntry): number {
	const stamp = typeof entry.endedAt === 'string' ? entry.endedAt : entry.startedAt;
	const parsed = typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
	return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Each audit's newest recorded completion in the project's run ledger. An audit run's line names
 * in `auditFindings` only the audits it completed, each with its own count and zeros included, and
 * a failed attempt records an empty map. So a line that doesn't name an audit says nothing about
 * it, whatever the run was launched to do: an `--audit-all` or multi-audit run that stopped early
 * is credited only with the audits it reached.
 * @param entries Finalized ledger lines, one per run.
 * @returns The newest completion per audit name; an audit no line names is absent.
 */
export function auditCompletionsFromLedger(
	entries: readonly RawRunLedgerEntry[],
): Map<string, AuditCompletion> {
	const newest = new Map<string, { at: number; completion: AuditCompletion }>();
	for (const entry of entries) {
		const at = ledgerTime(entry);
		for (const [auditName, count] of recordedCounts(entry)) {
			const held = newest.get(auditName);
			if (held && held.at > at) continue;
			newest.set(auditName, {
				at,
				completion: {
					findings: count,
					finishedAt: typeof entry.endedAt === 'string' ? entry.endedAt : null,
					runId: typeof entry.runId === 'string' ? entry.runId : null,
				},
			});
		}
	}
	return new Map([...newest].map(([auditName, { completion }]) => [auditName, completion]));
}

// The audits one ledger line recorded findings for, each with a finite count; none for a line
// without an auditFindings map.
function recordedCounts(entry: RawRunLedgerEntry): [string, number][] {
	const findings = entry.auditFindings;
	if (typeof findings !== 'object' || findings === null || Array.isArray(findings)) return [];
	return Object.entries(findings).filter(
		(pair): pair is [string, number] => typeof pair[1] === 'number' && Number.isFinite(pair[1]),
	);
}
