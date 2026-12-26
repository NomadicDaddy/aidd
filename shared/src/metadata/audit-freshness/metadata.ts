import { join } from 'node:path';

import { METADATA_DIR } from '../paths.ts';
import { createAuditFreshnessContext, currentGitHead } from './git.ts';
import { declaresSkippedStatus, unavailableMarker } from './unavailable.ts';

const AUDIT_FRESHNESS_METADATA_PREFIX = 'aidd:audit-report-meta';
export const AUDIT_STALE_THRESHOLD_DAYS = 30;

export const AUDIT_CODE_CHANGE_THRESHOLDS = {
	codeCommits: 10,
	sourceFiles: 25,
	sourceLines: 750,
} as const;

/**
 * `not_applicable` is a conditional audit whose newest report says it does not apply to the project.
 * It is neither evidence nor a gap: no reader counts it as fresh, stale or missing.
 */
export type AuditFreshnessStatus = 'fresh' | 'missing' | 'not_applicable' | 'stale';
export type AuditStaleReason =
	'age' | 'baseline_missing' | 'code_commits' | 'source_files' | 'source_lines';

export interface AuditChangeCounts {
	codeCommits: number;
	sourceFiles: number;
	sourceLines: number;
}

export interface AuditFreshnessThresholds {
	codeCommits: number;
	sourceFiles: number;
	sourceLines: number;
	staleDays: number;
}

export interface AuditReportFreshness {
	ageDays: null | number;
	changes: AuditChangeCounts | null;
	gitInspected: boolean;
	lastReportAt: null | string;
	report: null | string;
	staleReasons: AuditStaleReason[];
	status: AuditFreshnessStatus;
	thresholds: AuditFreshnessThresholds;
}

export interface AuditReportFindingReference {
	featureId: string;
	fingerprint: string;
}

export interface AuditReportMetadataV1 {
	generatedAt: string;
	gitHead: null | string;
	version: 1;
}

export interface AuditReportMetadataV2 {
	findings: AuditReportFindingReference[];
	generatedAt: string;
	gitHead: null | string;
	version: 2;
}

export type AuditReportMetadata = AuditReportMetadataV1 | AuditReportMetadataV2;

export const thresholds: AuditFreshnessThresholds = {
	codeCommits: AUDIT_CODE_CHANGE_THRESHOLDS.codeCommits,
	sourceFiles: AUDIT_CODE_CHANGE_THRESHOLDS.sourceFiles,
	sourceLines: AUDIT_CODE_CHANGE_THRESHOLDS.sourceLines,
	staleDays: AUDIT_STALE_THRESHOLD_DAYS,
};

export async function buildAuditReportMetadata(
	projectDir: string,
	timestamp = new Date(),
	findings: AuditReportFindingReference[] = [],
	inspectedGitHead?: null | string,
): Promise<AuditReportMetadata> {
	const context = createAuditFreshnessContext();
	return {
		findings: findings.map((finding) => ({ ...finding })),
		generatedAt: timestamp.toISOString(),
		// A run that audited a fixed checkout must stamp the revision it actually inspected, not
		// whatever the destination's HEAD has become by persistence time: a later legitimate main
		// movement must not change the recorded audited pin, or every freshness range starts past
		// churn the audit never saw. Undefined means nobody captured one — a caller without a run
		// identity or a replay from a dead run's log — and the destination's own HEAD is then the
		// best known answer. Null stays null: a non-git checkout has no head to name.
		gitHead:
			inspectedGitHead !== undefined
				? inspectedGitHead
				: await currentGitHead(projectDir, context),
		version: 2,
	};
}

export function prependAuditReportMetadata(content: string, metadata: AuditReportMetadata): string {
	const body = stripAuditReportMetadata(content);
	return `<!-- ${AUDIT_FRESHNESS_METADATA_PREFIX} ${JSON.stringify(metadata)} -->\n${body}`;
}

export function parseAuditReportMetadata(content: string): AuditReportMetadata | null {
	const pattern = new RegExp(`<!--\\s*${AUDIT_FRESHNESS_METADATA_PREFIX}\\s+([^]*?)\\s*-->`, 'm');
	const match = content.match(pattern);
	if (!match?.[1]) return null;
	try {
		const parsed = JSON.parse(match[1]) as Record<string, unknown>;
		if (parsed.version !== 1 && parsed.version !== 2) return null;
		if (
			typeof parsed.generatedAt !== 'string' ||
			Number.isNaN(Date.parse(parsed.generatedAt))
		) {
			return null;
		}
		if (parsed.gitHead !== null && typeof parsed.gitHead !== 'string') {
			return null;
		}
		if (parsed.version === 2) {
			const findings = parseFindingReferences(parsed.findings);
			// A malformed findings array loses only the finding links; the freshness fields are
			// intact and still decide whether the report is stale, so degrade to the version-1
			// header shape rather than treating the whole header as absent.
			if (findings !== null) {
				return {
					findings,
					generatedAt: parsed.generatedAt,
					gitHead: parsed.gitHead ?? null,
					version: 2,
				};
			}
		}
		return {
			generatedAt: parsed.generatedAt,
			gitHead: parsed.gitHead ?? null,
			version: 1,
		};
	} catch {
		return null;
	}
}

function parseFindingReferences(value: unknown): AuditReportFindingReference[] | null {
	if (!Array.isArray(value)) return null;
	const findings: AuditReportFindingReference[] = [];
	for (const entry of value) {
		if (typeof entry !== 'object' || entry === null) return null;
		const record = entry as Record<string, unknown>;
		if (
			typeof record.featureId !== 'string' ||
			record.featureId.length === 0 ||
			typeof record.fingerprint !== 'string' ||
			!/^f1-[a-f0-9]{64}$/.test(record.fingerprint)
		) {
			return null;
		}
		findings.push({ featureId: record.featureId, fingerprint: record.fingerprint });
	}
	return findings;
}

const aiddCommentLinePattern = /^<!--\s*aidd:.*-->$/;

/**
 * Whether a report file opens with one of the given markers. A report's own kind is declared only
 * by the aidd comment lines at the very top of the file: the freshness header, then whatever
 * marker the writer put ahead of the report text. The same text further down is the report
 * quoting a marker, which an audit of aidd itself can do, and says nothing about the report.
 * Every reader that passes over marked reports asks this one question, so they cannot disagree.
 * @param content The report file's content.
 * @param markers The marker lines to look for.
 * @returns True when a leading aidd comment line is exactly one of the markers.
 */
export function reportOpensWithMarker(content: string, markers: readonly string[]): boolean {
	let lineStart = 0;
	while (lineStart < content.length) {
		const lineEnd = content.indexOf('\n', lineStart);
		const line = content.slice(lineStart, lineEnd === -1 ? content.length : lineEnd).trim();
		if (!aiddCommentLinePattern.test(line)) return false;
		if (markers.includes(line)) return true;
		if (lineEnd === -1) return false;
		lineStart = lineEnd + 1;
	}
	return false;
}

/**
 * Whether a report on disk is something other than audit evidence, for a reader passing over the
 * given markers. A report is excluded when it opens with one of them. A reader that passes over
 * could-not-run reports also passes over a report whose own status line says the audit was
 * skipped: reports written before the could-not-run marker existed carry no marker, and a report
 * that says nothing measured the project must not be what makes its audit current. Only the
 * status line counts, so a measured report that names the same phrase against one sub-metric it
 * could not collect is still evidence.
 * @param content The report file's content.
 * @param markers The markers the reader passes over.
 * @returns True when the reader must pass this report over.
 */
export function reportIsNotEvidence(content: string, markers: readonly string[]): boolean {
	if (reportOpensWithMarker(content, markers)) return true;
	return markers.includes(unavailableMarker) && declaresSkippedStatus(content);
}

function stripAuditReportMetadata(content: string): string {
	const pattern = new RegExp(
		`^<!--\\s*${AUDIT_FRESHNESS_METADATA_PREFIX}\\s+[^]*?\\s*-->\\r?\\n?`,
		'm',
	);
	return content.replace(pattern, '');
}

export function auditReportsDir(projectDir: string): string {
	return join(projectDir, METADATA_DIR, 'audit-reports');
}

export function auditReportPath(projectDir: string, auditName: string, timestamp: Date): string {
	const safeAuditName = auditName.replace(/[^A-Za-z0-9_-]/g, '-');
	const date = timestamp.toISOString().slice(0, 10);
	return join(auditReportsDir(projectDir), `${safeAuditName}-${date}.md`);
}
