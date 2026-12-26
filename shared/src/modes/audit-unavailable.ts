import { readFile } from 'node:fs/promises';

import type { AuditReportInput } from './audit-shared.ts';

import { auditReportPath, reportIsNotEvidence } from '../metadata/audit-freshness.ts';
import {
	type AuditApplicabilityRule,
	notApplicableMarker,
	notApplicableRuleOf,
} from '../metadata/audit-freshness/not-applicable.ts';
import { declaresSkippedStatus, withheldScoreValue } from './audit-instruments.ts';
import { simulationMarker, unavailableMarker } from './audit-shared.ts';

const withheldScoreReason =
	'the report declared a numeric score with no validated instruments[] entry, so nothing measured it';

const selfDeclaredSkipReason = `the report declares its status as \`${withheldScoreValue}\`, so by its own account the audit was not performed`;

/** What a persisted result is: audit evidence, or one of the two answers that stand in for it. */
export type ReportStanding =
	| { kind: 'evidence' }
	| { kind: 'not-applicable'; reason: string; rule: AuditApplicabilityRule }
	| { kind: 'unavailable'; reason: string };

/**
 * Settles what a result is. Whether it could not run is asked first, so a result that says it was
 * skipped is never taken for one that does not apply.
 * @param report The parsed result, carrying the status the agent declared if any.
 * @param scoreWithheld Whether a score in the report had to be withheld.
 * @param reportMarkdown The report text as the agent wrote it.
 * @returns The standing the report is written and counted with.
 */
export function reportStanding(
	report: AuditReportInput,
	scoreWithheld: boolean,
	reportMarkdown: string,
): ReportStanding {
	const unavailableReason = unavailableReasonFor(report, scoreWithheld, reportMarkdown);
	if (unavailableReason !== undefined) return { kind: 'unavailable', reason: unavailableReason };
	if (report.notApplicable === undefined) return { kind: 'evidence' };
	const { reason, rule } = report.notApplicable;
	return { kind: 'not-applicable', reason: onOneLine(reason), rule };
}

function onOneLine(reason: string): string {
	return reason.replace(/\s+/gu, ' ');
}

/**
 * Why an audit's result is not evidence, when it is not. An audit produced no usable evidence
 * when the agent said it could not run, when a measurement audit printed a score that had to be
 * withheld, or when the report's own status line carries the skipped status. The last case is
 * read from the text and not trusted to the agent's `auditStatus`: a report that says it was
 * skipped must never be what makes its audit current. Only the status line counts, because a
 * measured report may name the same phrase against one sub-metric it could not collect.
 * @param report The parsed result, carrying the reason the agent gave if it declared one.
 * @param scoreWithheld Whether a score in the report had to be withheld.
 * @param reportMarkdown The report text as the agent wrote it.
 * @returns The reason the audit could not run, or undefined when the report is evidence.
 */
function unavailableReasonFor(
	report: AuditReportInput,
	scoreWithheld: boolean,
	reportMarkdown: string,
): string | undefined {
	if (report.unavailableReason !== undefined) {
		return onOneLine(report.unavailableReason);
	}
	if (scoreWithheld) return withheldScoreReason;
	return declaresSkippedStatus(reportMarkdown) ? selfDeclaredSkipReason : undefined;
}

/**
 * The text written to the report file. The marker is what tells a freshness reader that the
 * audit could not run or does not apply; the reason line is there for the person who opens the
 * file to find out why. All markers go on the leading lines, which is the only place a
 * freshness reader looks for them.
 * @param reportMarkdown The report text, with any unbacked score already withheld.
 * @param simulated Whether the launch explicitly selected simulation.
 * @param standing What the result is.
 * @returns The report content, prefixed with the markers that apply.
 */
export function finalReportContent(
	reportMarkdown: string,
	simulated: boolean,
	standing: ReportStanding,
): string {
	const body = `${standingHeader(standing)}${reportMarkdown}`;
	return simulated ? `${simulationMarker}\n${body}` : body;
}

function standingHeader(standing: ReportStanding): string {
	switch (standing.kind) {
		case 'evidence':
			return '';
		case 'not-applicable':
			return `${notApplicableMarker(standing.rule)}\n> **Audit not applicable:** ${standing.reason}\n\n`;
		case 'unavailable':
			return `${unavailableMarker}\n> **Audit could not run:** ${standing.reason}\n\n`;
	}
}

/**
 * The report already written for this audit today, when it is real evidence. Reports are one
 * file per audit per day, so writing a could-not-run or not-applicable result would replace it: the
 * real text would be gone and the audit would read as never performed. A same-day report that is
 * itself one of those, or simulated, or that declares itself skipped, is not evidence and may be
 * replaced.
 * @param projectDir The project whose reports are read.
 * @param auditName The audit about to be reported as could-not-run or not applicable.
 * @returns The path of the real report to leave in place, or undefined when there is none.
 */
export async function sameDayEvidenceReport(
	projectDir: string,
	auditName: string,
): Promise<string | undefined> {
	const path = auditReportPath(projectDir, auditName, new Date());
	const existing = await readFile(path, 'utf8').catch(() => undefined);
	if (existing === undefined) return undefined;
	if (notApplicableRuleOf(existing) !== undefined) return undefined;
	return reportIsNotEvidence(existing, [simulationMarker, unavailableMarker]) ? undefined : path;
}
