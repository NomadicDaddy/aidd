import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { writeFileAtomic } from '../lib/atomicWrite.ts';
import {
	type AuditFreshnessContext,
	baselineCommitMissing,
	cachedGitNumstatOutput,
	createAuditFreshnessContext,
	isGitWorktree,
	parseGitNumstatLog,
} from './audit-freshness/git.ts';
import {
	AUDIT_CODE_CHANGE_THRESHOLDS,
	AUDIT_STALE_THRESHOLD_DAYS,
	type AuditChangeCounts,
	type AuditReportFindingReference,
	type AuditReportFreshness,
	type AuditReportMetadata,
	auditReportPath,
	auditReportsDir,
	type AuditStaleReason,
	buildAuditReportMetadata,
	parseAuditReportMetadata,
	prependAuditReportMetadata,
	reportIsNotEvidence,
	thresholds,
} from './audit-freshness/metadata.ts';
import { notApplicableRuleOf } from './audit-freshness/not-applicable.ts';

export {
	type AuditFreshnessContext,
	clearGitHistoryCache,
	createAuditFreshnessContext,
	currentGitHead,
} from './audit-freshness/git.ts';
export {
	type AuditChangeCounts,
	type AuditReportFindingReference,
	type AuditReportFreshness,
	type AuditReportMetadata,
	auditReportPath,
	type AuditStaleReason,
	parseAuditReportMetadata,
	prependAuditReportMetadata,
	reportIsNotEvidence,
	reportOpensWithMarker,
} from './audit-freshness/metadata.ts';

interface AuditReportSnapshot {
	content: string;
	mtimeMs: number;
	report: string;
}

interface AuditFreshnessOptions {
	context?: AuditFreshnessContext;
	/**
	 * A report that opens with any of these markers is not evidence and is passed over. Naming
	 * the could-not-run marker also passes over an unmarked report whose status line says the
	 * audit was skipped.
	 */
	excludedReportMarkers?: readonly string[];
	now?: Date;
}

export async function evaluateAuditReportFreshness(
	projectDir: string,
	auditName: string,
	options: AuditFreshnessOptions = {},
): Promise<AuditReportFreshness> {
	const now = options.now ?? new Date();
	const context = options.context ?? createAuditFreshnessContext();
	const latest = await latestAuditReport(
		projectDir,
		auditName,
		options.excludedReportMarkers ?? [],
		context,
	);
	if (!latest) {
		return {
			ageDays: null,
			changes: null,
			gitInspected: false,
			lastReportAt: null,
			report: null,
			staleReasons: [],
			status: 'missing',
			thresholds,
		};
	}

	const metadata = parseAuditReportMetadata(latest.content);
	const lastReportAt = metadata?.generatedAt ?? new Date(latest.mtimeMs).toISOString();
	const ageDays = Math.floor((now.getTime() - Date.parse(lastReportAt)) / 86_400_000);
	const notApplicableRule = notApplicableRuleOf(latest.content);
	// Neither time nor code brings a proposal into being, so this answer cannot go out of date.
	if (notApplicableRule === 'proposal') {
		return {
			ageDays,
			changes: null,
			gitInspected: false,
			lastReportAt,
			report: latest.report,
			staleReasons: [],
			status: 'not_applicable',
			thresholds,
		};
	}
	const staleReasons: AuditStaleReason[] = [];
	if (ageDays > AUDIT_STALE_THRESHOLD_DAYS) staleReasons.push('age');

	const changes = await codeChangesSinceReport(projectDir, latest, metadata, context);
	// A working repository that no longer holds the report's baseline has changed since the report
	// by an amount nobody can count, so the report is stale whatever its age. Every other null
	// keeps the age-only fallback (audit-report-code-change-staleness clause 4).
	if (
		changes === null &&
		metadata?.gitHead &&
		(await baselineCommitMissing(projectDir, metadata.gitHead, context))
	) {
		staleReasons.push('baseline_missing');
	}
	if (changes !== null) {
		if (changes.codeCommits >= AUDIT_CODE_CHANGE_THRESHOLDS.codeCommits) {
			staleReasons.push('code_commits');
		}
		if (changes.sourceFiles >= AUDIT_CODE_CHANGE_THRESHOLDS.sourceFiles) {
			staleReasons.push('source_files');
		}
		if (changes.sourceLines >= AUDIT_CODE_CHANGE_THRESHOLDS.sourceLines) {
			staleReasons.push('source_lines');
		}
	}

	const currentStatus = notApplicableRule === undefined ? 'fresh' : 'not_applicable';
	return {
		ageDays,
		changes,
		gitInspected: changes !== null,
		lastReportAt,
		report: latest.report,
		staleReasons,
		status: staleReasons.length > 0 ? 'stale' : currentStatus,
		thresholds,
	};
}

export async function writeAuditReportWithMetadata(
	projectDir: string,
	auditName: string,
	content: string,
	timestamp = new Date(),
	findings: AuditReportFindingReference[] = [],
	inspectedGitHead?: null | string,
): Promise<string> {
	const path = auditReportPath(projectDir, auditName, timestamp);
	const metadata = await buildAuditReportMetadata(
		projectDir,
		timestamp,
		findings,
		inspectedGitHead,
	);
	const body = prependAuditReportMetadata(content, metadata);
	await mkdir(auditReportsDir(projectDir), { recursive: true });
	await writeFileAtomic(path, body.endsWith('\n') ? body : `${body}\n`);
	return path;
}

async function readReportDirEntries(
	reportDir: string,
	context?: AuditFreshnessContext,
): Promise<string[]> {
	const cache = context?.reportDirEntries;
	if (!cache) return await readdir(reportDir).catch(() => []);
	let pending = cache.get(reportDir);
	if (!pending) {
		pending = readdir(reportDir).catch(() => []);
		cache.set(reportDir, pending);
	}
	return await pending;
}

// The audit's report files, newest first, whatever they record. Memoised per context, since a
// maturity row reads them for both its freshness and its newest-report date; callers only read
// the shared array.
async function stampedReports(
	reportDir: string,
	auditName: string,
	context?: AuditFreshnessContext,
): Promise<{ entry: string; mtimeMs: number }[]> {
	const cache = context?.stampedReports;
	if (!cache) return await statReports(reportDir, auditName, context);
	const key = `${reportDir}\0${auditName}`;
	let pending = cache.get(key);
	if (!pending) {
		pending = statReports(reportDir, auditName, context);
		cache.set(key, pending);
	}
	return await pending;
}

async function statReports(
	reportDir: string,
	auditName: string,
	context?: AuditFreshnessContext,
): Promise<{ entry: string; mtimeMs: number }[]> {
	const entries = await readReportDirEntries(reportDir, context);
	const matching = entries.filter(
		(entry) => entry.startsWith(`${auditName}-`) && entry.endsWith('.md'),
	);
	const stamped = await Promise.all(
		matching.map(async (entry) => {
			try {
				const stats = await stat(join(reportDir, basename(entry)));
				return { entry, mtimeMs: stats.mtimeMs };
			} catch {
				return null;
			}
		}),
	);
	return stamped
		.filter((item): item is { entry: string; mtimeMs: number } => item !== null)
		.sort((left, right) => right.mtimeMs - left.mtimeMs);
}

/**
 * When the audit's newest report file was written, counting reports that are not evidence, such
 * as one recording that the audit could not run.
 * @param projectDir The project whose audit reports are read.
 * @param auditName The audit to look for.
 * @param context The per-request cache shared by every audit of one project.
 * @returns The newest report file's modification time, or null when the audit has none.
 */
export async function latestAuditReportFileAt(
	projectDir: string,
	auditName: string,
	context?: AuditFreshnessContext,
): Promise<null | string> {
	const [newest] = await stampedReports(auditReportsDir(projectDir), auditName, context);
	return newest ? new Date(newest.mtimeMs).toISOString() : null;
}

// Only the newest surviving report is ever returned, so stat the candidates first and read
// exactly the one that wins. Reading every historical report of every audit up front cost
// ~116 ms per request on a 335-file report directory to discard all but 39 of the bodies.
// Whether a report is excluded can only be seen in the content, so walk newest-first and read
// until one passes — the same result, and still one read in the common case where the newest
// report is not excluded.
async function latestAuditReport(
	projectDir: string,
	auditName: string,
	excludedReportMarkers: readonly string[],
	context?: AuditFreshnessContext,
): Promise<AuditReportSnapshot | null> {
	const reportDir = auditReportsDir(projectDir);
	const candidates = await stampedReports(reportDir, auditName, context);
	for (const candidate of candidates) {
		let content: string;
		try {
			content = await readFile(join(reportDir, basename(candidate.entry)), 'utf8');
		} catch {
			continue;
		}
		if (reportIsNotEvidence(content, excludedReportMarkers)) continue;
		return {
			content,
			mtimeMs: candidate.mtimeMs,
			report: candidate.entry,
		} satisfies AuditReportSnapshot;
	}
	return null;
}

async function codeChangesSinceReport(
	projectDir: string,
	report: AuditReportSnapshot,
	metadata: AuditReportMetadata | null,
	context: AuditFreshnessContext,
): Promise<AuditChangeCounts | null> {
	if (!(await isGitWorktree(projectDir, context))) return null;
	const args = metadata?.gitHead
		? ['log', '--numstat', '--format=commit:%H', `${metadata.gitHead}..HEAD`]
		: [
				'log',
				`--since=${new Date(report.mtimeMs).toISOString()}`,
				'--numstat',
				'--format=commit:%H',
			];
	const output = await cachedGitNumstatOutput(projectDir, args, context);
	if (output === null) return null;
	return parseGitNumstatLog(output);
}
