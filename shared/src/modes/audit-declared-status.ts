import type { AuditApplicabilityRule } from '../metadata/audit-freshness/not-applicable.ts';

import { type AuditReportInput, type InvalidAuditReport, stringValue } from './audit-shared.ts';

interface ParsedAuditResult {
	invalid: InvalidAuditReport[];
	reports: AuditReportInput[];
}

/**
 * Whether the result says the audit was not performed, instead of reporting one.
 * @param structured The agent's structured result.
 * @returns True when the result declares either status that stands in for a report.
 */
export function declaresNoReport(structured: Record<string, unknown>): boolean {
	return structured.auditStatus === 'unavailable' || structured.auditStatus === 'not_applicable';
}

// The claim needs its reason and nothing else. It may carry findings: a project that should be
// measurable and has no way to produce the measurement has a defect worth filing, and such a
// finding is held to the same shape as any other. No justification is asked for an empty list,
// because nothing was inspected.
function unavailableResult(
	auditName: string,
	structured: Record<string, unknown>,
	findingReasons: string[],
): ParsedAuditResult {
	const unavailableReason = stringValue(structured.unavailableReason);
	if (unavailableReason !== undefined && findingReasons.length === 0) {
		return { invalid: [], reports: [{ auditName, structured, unavailableReason }] };
	}
	const reasons = [...findingReasons];
	if (unavailableReason === undefined) {
		reasons.push('auditStatus "unavailable" requires a non-empty unavailableReason');
	}
	return {
		invalid: [{ auditName, reason: `invalid unavailable result: ${reasons.join('; ')}` }],
		reports: [],
	};
}

function carriesFindings(structured: Record<string, unknown>): boolean {
	const findings = structured.auditFindings ?? structured.findings ?? [];
	return !Array.isArray(findings) || findings.length > 0;
}

// Only an audit whose own definition is conditional may answer this way; from any other it would
// be a way to skip the work and still be counted as settled. The answer means nothing was examined,
// so findings contradict it.
function notApplicableResult(
	auditName: string,
	structured: Record<string, unknown>,
	rule: AuditApplicabilityRule | undefined,
): ParsedAuditResult {
	const reason = stringValue(structured.notApplicableReason);
	const withFindings = carriesFindings(structured);
	if (rule !== undefined && reason !== undefined && !withFindings) {
		return {
			invalid: [],
			reports: [{ auditName, notApplicable: { reason, rule }, structured }],
		};
	}
	const reasons: string[] = [];
	if (rule === undefined) reasons.push('its definition declares no applicability rule');
	if (reason === undefined) reasons.push('a non-empty notApplicableReason is required');
	if (withFindings) reasons.push('it cannot carry findings');
	return {
		invalid: [{ auditName, reason: `invalid not-applicable result: ${reasons.join('; ')}` }],
		reports: [],
	};
}

/**
 * Parses a result that declares the audit could not run or does not apply.
 * @param auditName The audit the result belongs to.
 * @param structured The agent's structured result, for which `declaresNoReport` holds.
 * @param rule The applicability rule the audit's definition declares, if it is conditional.
 * @param findingReasons What is wrong with the findings the result carries.
 * @returns The one report input, or why the result is rejected.
 */
export function declaredStatusResult(
	auditName: string,
	structured: Record<string, unknown>,
	rule: AuditApplicabilityRule | undefined,
	findingReasons: string[],
): ParsedAuditResult {
	return structured.auditStatus === 'unavailable'
		? unavailableResult(auditName, structured, findingReasons)
		: notApplicableResult(auditName, structured, rule);
}
