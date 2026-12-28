import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { AuditReportFindingReference } from './audit-freshness.ts';
import type {
	FindingLedgerEvent,
	FindingLedgerEventInput,
	FindingLedgerRead,
} from './findings-ledger.ts';

import { writeFileAtomic } from '../lib/atomicWrite.ts';
import { readAppVersion } from './app-version.ts';
import {
	type Feature,
	FEATURE_STATUSES,
	featureMatchesQuery,
	type FeatureQuery,
	type FeatureStats,
	type FeatureValidationResult,
	isValidFeatureStatus,
	summarizeFeatures,
} from './features.ts';
import { withoutStaleStatement } from './features/ships-nothing.ts';
import { assertStatusContext } from './features/status-context.ts';
import { assertAcceptanceKept } from './features/statuses.ts';
import { type IterationRecord } from './iterations.ts';
import { metadataPath, STOP_FILE } from './paths.ts';
import { type Roadmap, serializeRoadmap } from './roadmap.ts';
import { type ArtifactCheckResult, runArtifactCheck } from './store/artifacts.ts';
import { ensureFeatureAssigned as ensureFeatureRoadmapAssignment } from './store/assignment.ts';
import {
	generateChangelog,
	listAuditReports,
	readAuditReport,
	writeAuditReport,
	writeChangelog,
} from './store/documents.ts';
import {
	featureFilePath,
	persistFeatureFile,
	readExistingFeature,
	readFeatureFile,
} from './store/feature-files.ts';
import { remediatedFindingEvent, remediationCandidate } from './store/finding-lifecycle.ts';
import { missingCopyWarnings } from './store/note-copies.ts';
import {
	type FeatureEntries,
	type FeatureReadFailure,
	readFeatureEntries,
} from './store/read-failures.ts';
import { parseRoadmapFile } from './store/roadmap-file.ts';
import {
	appendFindingEvent,
	appendRunSummary,
	readFindingEvents,
	writeIteration,
} from './store/runHistory.ts';
import { applyCompletionTimestamp, applyCreationStatusPolicy } from './store/status-policy.ts';
import { evaluateFeatureValidation } from './store/validation.ts';

export { type ArtifactCheckResult, type ArtifactStatus } from './store/artifacts.ts';
export { InvalidRoadmapError } from './store/errors.ts';
export { type FeatureReadFailure } from './store/read-failures.ts';
export { parseRoadmapFile } from './store/roadmap-file.ts';

export interface AiddStore {
	appendFindingEvent(event: FindingLedgerEventInput): Promise<void>;
	appendRunSummary(summary: Record<string, unknown>): Promise<void>;
	checkArtifacts(): Promise<ArtifactCheckResult>;
	ensureFeatureAssigned(feature: Feature): Promise<void>;
	generateChangelog(): Promise<string>;
	getFeatureStats(query?: FeatureQuery): Promise<FeatureStats>;
	hasStopRequested(stopFile?: string): Promise<boolean>;
	listAuditReports(): Promise<string[]>;
	listFeatureReadFailures(): Promise<FeatureReadFailure[]>;
	listFeatures(query?: FeatureQuery): Promise<Feature[]>;
	/** The project this store is rooted at — needed by callers whose behavior depends on which
	 * repository the metadata belongs to (see metadata/reconcile.ts), not just on its contents. */
	readonly projectDir: string;
	readAuditReport(filename: string): Promise<string>;
	readFeature(id: string): Promise<Feature>;
	/** Parsed ledger events only; see readFindingLedger for the skipped-line count. */
	readFindingEvents(): Promise<FindingLedgerEvent[]>;
	readFindingLedger(): Promise<FindingLedgerRead>;
	readRoadmap(): Promise<Roadmap>;
	validateFeatures(query?: FeatureQuery): Promise<FeatureValidationResult>;
	writeAuditReport(
		auditName: string,
		content: string,
		timestamp?: Date,
		findings?: AuditReportFindingReference[],
		/** The inspected revision the report's freshness pin names; see audit-persist. */
		inspectedGitHead?: null | string,
	): Promise<string>;
	writeChangelog(content?: string): Promise<string>;
	writeFeature(feature: Feature): Promise<void>;
	writeIteration(record: IterationRecord): Promise<number>;
	writeRoadmap(roadmap: Roadmap): Promise<void>;
}

export class FileAiddStore implements AiddStore {
	readonly metadataDir: string;
	readonly projectDir: string;

	constructor(projectDir: string) {
		this.projectDir = projectDir;
		this.metadataDir = metadataPath(projectDir);
	}

	// Unreadable or invalid entries are skipped here; listFeatureReadFailures and validateFeatures
	// report them.
	async listFeatures(query: FeatureQuery = {}): Promise<Feature[]> {
		return (await this.readFeatureEntries()).features
			.filter((feature) => featureMatchesQuery(feature, query))
			.sort((a, b) => (a.directory ?? a.id).localeCompare(b.directory ?? b.id));
	}

	async listFeatureReadFailures(): Promise<FeatureReadFailure[]> {
		return (await this.readFeatureEntries()).failures;
	}

	private async readFeatureEntries(): Promise<FeatureEntries> {
		return readFeatureEntries(this.metadataDir, (directory) => this.readFeature(directory));
	}

	async getFeatureStats(query: FeatureQuery = {}): Promise<FeatureStats> {
		return summarizeFeatures(
			await this.listFeatures({ ...query, includeAudit: query.includeAudit ?? true }),
		);
	}

	async readFeature(id: string): Promise<Feature> {
		return readFeatureFile(this.metadataDir, id);
	}

	async writeFeature(feature: Feature): Promise<void> {
		// Refuse to persist a status outside the canonical vocabulary — strays like 'done'
		// or 'verified' are invalid data that downstream readers must never have to alias.
		if (feature.status !== undefined && !isValidFeatureStatus(feature.status)) {
			throw new Error(
				`Invalid feature status '${feature.status}' for '${feature.directory ?? feature.id}' — allowed: ${FEATURE_STATUSES.join(', ')}`,
			);
		}
		// Brand-new roadmap-planned work mapped beyond MVP is born waiting_approval
		// (see store/status-policy.ts); updates to existing features never restatus.
		const id = feature.directory ?? feature.id;
		// A parked or accepted status carries its own context: blocked names what clears it, and a
		// record that waits for acceptance keeps that context until it carries the acceptance.
		assertStatusContext(feature, id);
		const existingFeature = await readExistingFeature(this.metadataDir, id);
		assertAcceptanceKept(existingFeature, feature, id);
		const resolved = await applyCreationStatusPolicy(feature, {
			featureExists: () =>
				stat(featureFilePath(this.metadataDir, id)).then(
					() => true,
					() => false,
				),
			listFeatures: () => this.listFeatures({ includeAudit: true }),
			readRoadmap: () => this.readRoadmap(),
		});
		// Completion instant, stamped here rather than at any one call site: a web status edit, the
		// reconcile pass and the orchestrator's post-run stamp all land in this one writer. Only an
		// entry into completed is dated, judged against the record on disk (see status-policy.ts).
		// The assignment pass gets the stamped record too — it can persist a priority-synced copy,
		// and handing it the pre-stamp one would write the timestamp straight back out.
		const stamped = withoutStaleStatement(applyCompletionTimestamp(resolved, existingFeature));
		// The remediation event lands before feature.json: if the append fails the record stays
		// in its prior state rather than reading completed with no ledger trace. The ledger, not
		// the previous status, decides whether this completion is the first (see finding-lifecycle).
		const remediationEvent = remediatedFindingEvent(
			existingFeature,
			stamped,
			id,
			remediationCandidate(existingFeature, stamped) ? await this.readFindingEvents() : [],
		);
		if (remediationEvent) await this.appendFindingEvent(remediationEvent);
		await persistFeatureFile(this.metadataDir, stamped);
		await this.ensureFeatureAssigned(stamped);
	}

	// Roadmap-assignment invariant: every persisted feature must be mapped to a milestone
	// while roadmap.json is present. Idempotent for already-mapped features (no roadmap
	// rewrite), so routine feature metadata writes incur no churn. Unmapped/invalid features
	// are assigned per selectAssignmentMilestone; a record with no priority of its own is
	// seeded with its milestone's.
	async ensureFeatureAssigned(feature: Feature): Promise<void> {
		await ensureFeatureRoadmapAssignment(feature, {
			listFeatures: () => this.listFeatures({ includeAudit: true }),
			persistFeature: (updated) => persistFeatureFile(this.metadataDir, updated),
			readRoadmap: () => this.readRoadmap(),
			writeRoadmap: (roadmap) => this.writeRoadmap(roadmap),
		});
	}

	async readRoadmap(): Promise<Roadmap> {
		const filePath = join(this.metadataDir, 'roadmap.json');
		return parseRoadmapFile(await readFile(filePath, 'utf8'), filePath);
	}

	async writeRoadmap(roadmap: Roadmap): Promise<void> {
		await mkdir(this.metadataDir, { recursive: true });
		await writeFileAtomic(join(this.metadataDir, 'roadmap.json'), serializeRoadmap(roadmap));
	}

	async writeIteration(record: IterationRecord): Promise<number> {
		return await writeIteration(this.metadataDir, record);
	}

	async appendFindingEvent(event: FindingLedgerEventInput): Promise<void> {
		await appendFindingEvent(this.metadataDir, event);
	}

	async readFindingEvents(): Promise<FindingLedgerEvent[]> {
		return (await readFindingEvents(this.metadataDir)).events;
	}

	async readFindingLedger(): Promise<FindingLedgerRead> {
		return await readFindingEvents(this.metadataDir);
	}

	// .aidd/runs.jsonl is the project-local aidd run ledger written by the orchestrator. It is
	// never committed: it is ignored in every profile, and aidd makes no commits of its own. It is
	// also NOT the web process tracking surface — web-launched process records live in the SQLite
	// `runs` table (see RunService).
	async appendRunSummary(summary: Record<string, unknown>): Promise<void> {
		await appendRunSummary(this.metadataDir, summary);
	}

	async generateChangelog(): Promise<string> {
		return await generateChangelog(this.metadataDir);
	}

	async writeChangelog(content?: string): Promise<string> {
		return await writeChangelog(this.metadataDir, content);
	}

	async listAuditReports(): Promise<string[]> {
		return await listAuditReports(this.metadataDir);
	}

	async readAuditReport(filename: string): Promise<string> {
		return await readAuditReport(this.metadataDir, filename);
	}

	async writeAuditReport(
		auditName: string,
		content: string,
		timestamp = new Date(),
		findings: AuditReportFindingReference[] = [],
		// The report destination stays this canonical store; only the freshness pin is separate,
		// because the run that produced the report may have inspected a different checkout.
		inspectedGitHead?: null | string,
	): Promise<string> {
		return await writeAuditReport(
			this.projectDir,
			auditName,
			content,
			timestamp,
			findings,
			inspectedGitHead,
		);
	}

	// A record that will not load counts as an invalid record, never as a deletion (#50327). The
	// query cannot classify a record it cannot read, so every read failure is reported.
	async validateFeatures(query: FeatureQuery = {}): Promise<FeatureValidationResult> {
		const entries = await this.readFeatureEntries();
		const scoped = { ...query, includeAudit: query.includeAudit ?? true };
		const features = entries.features
			.filter((feature) => featureMatchesQuery(feature, scoped))
			.sort((a, b) => (a.directory ?? a.id).localeCompare(b.directory ?? b.id));
		return evaluateFeatureValidation(
			features,
			() => this.readRoadmap(),
			entries.failures,
			() => readAppVersion(this.projectDir),
			() => missingCopyWarnings(this.projectDir, features),
		);
	}

	async checkArtifacts(): Promise<ArtifactCheckResult> {
		return runArtifactCheck(this.projectDir, this.metadataDir);
	}

	async hasStopRequested(stopFile = join(this.metadataDir, STOP_FILE)): Promise<boolean> {
		try {
			await stat(stopFile);
			return true;
		} catch {
			return false;
		}
	}
}
