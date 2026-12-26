import type { AiddStore } from '../metadata/store.ts';
import type {
	InvalidAuditReport,
	NormalizedAuditFinding,
	NotApplicableAudit,
	UnavailableAudit,
} from './audit-shared.ts';

import { templateRepoVersion } from '../metadata/template-ownership.ts';
import { conditionalAudits } from './audit-applicability.ts';
import {
	createModeFileChanges,
	type ModeFileChanges,
	recordAuditFeatureCreated,
	recordAuditReportWrite,
	recordFindingLedgerWrite,
	recordRoadmapChangeSince,
	snapshotFindingLedger,
	snapshotRoadmap,
} from './audit-file-changes.ts';
import { disambiguateFeatureId, normalizeFinding } from './audit-findings.ts';
import { enforceInstrumentBackedScore } from './audit-instruments.ts';
import { structuredAuditReports, structuredFindings, structuredReport } from './audit-parsing.ts';
import { finalReportContent, reportStanding, sameDayEvidenceReport } from './audit-unavailable.ts';

export interface AuditPersistInput {
	/**
	 * The source revision the run actually inspected, captured once from the execution checkout at
	 * startup. Reports are written to this canonical destination, but their freshness pin names the
	 * inspected revision: main may legitimately move between inspection and persistence, and the
	 * pin must not follow it. Undefined keeps the destination's own HEAD as the pin — the replay
	 * path for a dead run has no checkout left to read.
	 */
	inspectedGitHead?: null | string;
	ledgerStore?: AiddStore;
	projectDir: string;
	/** The run writing these reports; absent only for callers with no run identity. */
	runId?: string;
	/**
	 * The audits this result may belong to. The CLI passes the one audit the session was given;
	 * crash recovery passes every audit the dead run could have been on. The result's own
	 * `auditName` picks among them, and a result naming none of them is rejected.
	 */
	selectedAudits: readonly string[];
	/** Prefixes every report with the simulation banner when the launch explicitly selected it. */
	simulated: boolean;
	store: AiddStore;
	structured: Record<string, unknown> | undefined;
}

export interface AuditPersistResult {
	/** Audits that produced a report counting as evidence; the two lists below are not. */
	completedAudits: string[];
	fileChanges: ModeFileChanges;
	findingIds: string[];
	invalid: InvalidAuditReport[];
	/** Conditional audits that do not apply to the project; each has a report recording why. */
	notApplicableAudits: NotApplicableAudit[];
	perAuditFindingsCreated: Record<string, number>;
	perAuditFindingTotals: Record<string, number>;
	/** The report each audit wrote. An audit whose could-not-run result was not written has none. */
	perAuditReportPaths: Record<string, string>;
	/** Ledger lines that could not be parsed and were ignored for this persist. */
	skippedLedgerLines: number;
	suppressedDismissedCount: number;
	suppressedDuplicateCount: number;
	totalCreated: number;
	totalFindings: number;
	/**
	 * Audits that could not be performed. Each has a report carrying the could-not-run marker,
	 * so it stays stale, unless a real report from the same day was kept in its place.
	 */
	unavailableAudits: UnavailableAudit[];
	unmeasuredScoresWithheld: number;
}

/**
 * Turn a parsed AIDD_RESULT into on-disk audit reports and backlog finding features.
 *
 * Shared because the CLI audit mode is not the only caller: when a run dies after the
 * agent emitted its result but before the mode could persist it, the web backend recovers
 * the payload from the run log and replays it through this exact function. The two paths
 * must produce byte-identical artifacts, so the loop lives here rather than in either.
 */
export async function persistAuditReports(input: AuditPersistInput): Promise<AuditPersistResult> {
	const { projectDir, runId, selectedAudits, simulated, store, structured } = input;
	const ledgerStore = input.ledgerStore ?? store;
	const conditional = await conditionalAudits(selectedAudits);
	const parsed = structuredAuditReports(structured, selectedAudits, conditional);
	const completedAudits: string[] = [];
	const findingIds: string[] = [];
	const fileChanges = createModeFileChanges();
	const perAuditFindingTotals: Record<string, number> = {};
	const perAuditFindingsCreated: Record<string, number> = {};
	const perAuditReportPaths: Record<string, string> = {};
	const notApplicableAudits: NotApplicableAudit[] = [];
	const unavailableAudits: UnavailableAudit[] = [];
	let totalFindings = 0;
	let totalCreated = 0;
	let suppressedDismissedCount = 0;
	let suppressedDuplicateCount = 0;
	let unmeasuredScoresWithheld = 0;
	let existing = await store.listFeatures({ includeAudit: true });
	const ledger = await ledgerStore.readFindingLedger();
	const ledgerEvents = ledger.events;
	// Findings this same run already emitted: a crash-recovery replay of the run's payload
	// must recognize its own earlier writes instead of suppressing them as duplicates.
	const emittedByThisRun = new Map<string, string>();
	if (runId) {
		for (const event of ledgerEvents) {
			if (event.event === 'emitted' && event.runId === runId) {
				emittedByThisRun.set(event.fingerprint, event.featureId);
			}
		}
	}
	const takenIds = new Set(existing.map((feature) => feature.id));
	const findingLedgerExistedBefore = await snapshotFindingLedger(ledgerStore.projectDir);
	const roadmapBefore = await snapshotRoadmap(projectDir);
	const templateVersion = await templateRepoVersion(projectDir);

	for (const report of parsed.reports) {
		const findings = structuredFindings(report.structured);
		const normalized: NormalizedAuditFinding[] = [];
		let created = 0;
		const createdFindingReferences: { featureId: string; fingerprint: string }[] = [];
		for (const [index, rawFinding] of findings.entries()) {
			const finding = normalizeFinding(
				rawFinding,
				report.auditName,
				existing,
				index,
				ledgerEvents,
			);
			normalized.push(finding);
			const fingerprint = finding.feature.fingerprint;
			if (!fingerprint)
				throw new Error('Normalized audit finding is missing its fingerprint');
			const replayedFeatureId = emittedByThisRun.get(fingerprint);
			if (
				replayedFeatureId !== undefined &&
				existing.some((f) => f.id === replayedFeatureId)
			) {
				findingIds.push(replayedFeatureId);
				createdFindingReferences.push({ featureId: replayedFeatureId, fingerprint });
				created++;
				continue;
			}
			if (finding.disposition === 'suppress-duplicate') {
				await ledgerStore.appendFindingEvent({
					auditSource: report.auditName,
					event: 'suppressed-duplicate',
					featureId: requiredPriorFeatureId(finding),
					fingerprint,
					...(runId ? { runId } : {}),
				});
				suppressedDuplicateCount++;
				continue;
			}
			if (finding.disposition === 'suppress-dismissed') {
				await ledgerStore.appendFindingEvent({
					auditSource: report.auditName,
					event: 'suppressed-dismissed',
					featureId: requiredPriorFeatureId(finding),
					fingerprint,
					...(runId ? { runId } : {}),
				});
				suppressedDismissedCount++;
				continue;
			}
			finding.feature.id = disambiguateFeatureId(finding.feature.id, takenIds);
			takenIds.add(finding.feature.id);
			// Inside the template repository every feature record declares the template version
			// that owns it, and the template's own gate fails on one that does not.
			if (templateVersion !== undefined)
				finding.feature['spernakit_version'] = templateVersion;
			await store.writeFeature(finding.feature);
			await ledgerStore.appendFindingEvent({
				auditSource: report.auditName,
				event: 'emitted',
				featureId: finding.feature.id,
				fingerprint,
				...(runId ? { runId } : {}),
			});
			if (finding.disposition === 'recur') {
				await ledgerStore.appendFindingEvent({
					auditSource: report.auditName,
					event: 'recurred',
					featureId: finding.feature.id,
					fingerprint,
					priorFeatureId: requiredPriorFeatureId(finding),
					...(runId ? { runId } : {}),
				});
			}
			recordAuditFeatureCreated(fileChanges, projectDir, finding.feature.id);
			existing = [...existing, finding.feature];
			findingIds.push(finding.feature.id);
			createdFindingReferences.push({ featureId: finding.feature.id, fingerprint });
			created++;
		}

		const reportMarkdown = structuredReport(
			report.structured,
			report.auditName,
			normalized,
			created,
		);
		const enforced = enforceInstrumentBackedScore(
			report.auditName,
			report.structured,
			reportMarkdown,
		);
		if (enforced.withheld) unmeasuredScoresWithheld++;
		const standing = reportStanding(report, enforced.withheld, reportMarkdown);
		const finalReport = finalReportContent(enforced.reportMarkdown, simulated, standing);
		// Neither a could-not-run nor a not-applicable result replaces real evidence written earlier
		// the same day.
		const keptReport =
			standing.kind === 'evidence'
				? undefined
				: await sameDayEvidenceReport(projectDir, report.auditName);
		if (keptReport === undefined) {
			perAuditReportPaths[report.auditName] = await recordAuditReportWrite(
				fileChanges,
				projectDir,
				report.auditName,
				(timestamp) =>
					store.writeAuditReport(
						report.auditName,
						finalReport,
						timestamp,
						createdFindingReferences,
						input.inspectedGitHead,
					),
			);
		}

		if (standing.kind === 'evidence') {
			completedAudits.push(report.auditName);
		} else {
			const list = standing.kind === 'unavailable' ? unavailableAudits : notApplicableAudits;
			list.push({
				auditName: report.auditName,
				...(keptReport === undefined ? {} : { keptReport }),
				reason: standing.reason,
			});
		}
		perAuditFindingTotals[report.auditName] = findings.length;
		perAuditFindingsCreated[report.auditName] = created;
		totalFindings += findings.length;
		totalCreated += created;
	}
	if (totalFindings > 0) {
		recordFindingLedgerWrite(fileChanges, ledgerStore.projectDir, findingLedgerExistedBefore);
	}
	await recordRoadmapChangeSince(fileChanges, projectDir, roadmapBefore);

	return {
		completedAudits,
		fileChanges,
		findingIds,
		invalid: parsed.invalid,
		notApplicableAudits,
		perAuditFindingsCreated,
		perAuditFindingTotals,
		perAuditReportPaths,
		skippedLedgerLines: ledger.skippedLines,
		suppressedDismissedCount,
		suppressedDuplicateCount,
		totalCreated,
		totalFindings,
		unavailableAudits,
		unmeasuredScoresWithheld,
	};
}

function requiredPriorFeatureId(finding: { disposition: string; priorFeatureId?: string }): string {
	if (finding.priorFeatureId) return finding.priorFeatureId;
	throw new Error(`Audit finding disposition ${finding.disposition} requires a prior feature id`);
}
