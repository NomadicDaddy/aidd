import type { DirectorSuggestion } from 'aidd-shared';

import {
	defaultDirectorMaxPerBucket,
	defaultDirectorSuggestionGranularity,
} from 'aidd-shared/config';
import { count, eq } from 'drizzle-orm';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type {
	ProjectLocalIterationDto,
	ProjectLocalRunDto,
	ProjectSummaryMetadataDto,
} from '../../types.ts';
import type { FleetSummary, FleetSummaryProject } from './types.ts';
import type { DirectorConfig } from './types.ts';

import { suggestions } from '../../db/schema.ts';
import {
	applyDirectorAuditPolicy,
	buildFleetPriorityHealth,
	directorPriorityOrder,
	expandTargetedWork,
	sortPrioritizedWork,
} from '../directorPriority.ts';
import { type ProjectService } from '../projectService.ts';
import { isArchivedProject } from './helpers.ts';
import { FEATURE_COVERAGE_AUDIT_RECIPE } from './recipeLaunchPolicy.ts';

interface FileBackedRunResult {
	completedAt: null | string;
	status: null | string;
}

function timestampValue(value: null | string): number {
	if (!value) return 0;
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? 0 : parsed;
}

function sortTime(startedAt: null | string, endedAt: null | string): number {
	return Math.max(timestampValue(startedAt), timestampValue(endedAt));
}

function resultFromLocalRun(run: ProjectLocalRunDto): { sortTime: number } & FileBackedRunResult {
	let status = run.stopReason;
	if (!status && run.exitCode === 0) status = 'completed';
	if (!status && typeof run.exitCode === 'number') status = 'failed';
	return {
		completedAt: run.endedAt ?? run.startedAt,
		sortTime: sortTime(run.startedAt, run.endedAt),
		status,
	};
}

function resultFromLocalIteration(
	iteration: ProjectLocalIterationDto,
): { sortTime: number } & FileBackedRunResult {
	return {
		completedAt: iteration.endedAt ?? iteration.startedAt,
		sortTime: sortTime(iteration.startedAt, iteration.endedAt),
		status: iteration.status,
	};
}

function latestFileBackedRunResult(metadata: ProjectSummaryMetadataDto): FileBackedRunResult {
	const results = [
		...metadata.localRuns.map((run) => resultFromLocalRun(run)),
		...metadata.localIterations.map((iteration) => resultFromLocalIteration(iteration)),
	].filter((result) => result.sortTime > 0);
	const latest = results.sort((left, right) => right.sortTime - left.sortTime)[0];
	return latest
		? {
				completedAt: latest.completedAt,
				status: latest.status,
			}
		: { completedAt: null, status: null };
}

/** A project whose newest feature coverage report is this many days old, or has none, is due one. */
export const FEATURE_COVERAGE_STALE_DAYS = 30;

const FEATURE_COVERAGE_REPORT = /^feature-coverage-audit-\d{4}-\d{2}-\d{2}\.md$/;
const DAY_MS = 86_400_000;

async function reportMtime(path: string): Promise<null | number> {
	const info = await stat(path).catch(() => null);
	return info?.isFile() ? info.mtimeMs : null;
}

/**
 * Whole days since the newest `.aidd/reports/feature-coverage-audit-YYYY-MM-DD.md` was written, or
 * null when the project has none. Only that exact name counts, so a renamed or suffixed copy does
 * not make a project look audited. The age is taken from the file's mtime: reports are untracked,
 * so a checkout leaves it alone. A reports folder that cannot be read also gives null. That reads as
 * "recommend an audit", which is safe because the outcome is only a suggestion a person launches.
 *
 * @param projectPath The project's root folder.
 * @param now The time to measure the age from.
 * @returns The age in whole days, or null when there is no report.
 */
export async function featureCoverageAuditAgeDays(
	projectPath: string,
	now: number = Date.now(),
): Promise<null | number> {
	const dir = join(projectPath, '.aidd', 'reports');
	const names = await readdir(dir).catch(() => []);
	const reports = names.filter((name) => FEATURE_COVERAGE_REPORT.test(name));
	const mtimes = await Promise.all(reports.map((name) => reportMtime(join(dir, name))));
	const known = mtimes.filter((mtime): mtime is number => mtime !== null);
	if (known.length === 0) return null;
	return Math.max(0, Math.floor((now - Math.max(...known)) / DAY_MS));
}

/**
 * Drops a feature-coverage-audit suggestion for a project whose newest coverage report is under
 * FEATURE_COVERAGE_STALE_DAYS old. The prompt asks the Director not to make one, and this enforces
 * it whatever the model writes. A project with no report, or one this summary does not carry,
 * keeps its suggestion.
 *
 * @param suggestions The cycle's suggestions, as the model wrote them.
 * @param projects The fleet summary rows the cycle was given.
 * @returns The suggestions without a coverage audit for a recently audited project.
 */
export function dropFreshCoverageSuggestions(
	suggestions: DirectorSuggestion[],
	projects: readonly Pick<FleetSummaryProject, 'featureCoverageAuditAgeDays' | 'slug'>[],
): DirectorSuggestion[] {
	const fresh = new Set(
		projects
			.filter(
				(project) =>
					(project.featureCoverageAuditAgeDays ?? Infinity) < FEATURE_COVERAGE_STALE_DAYS,
			)
			.map((project) => project.slug),
	);
	return suggestions.filter(
		(suggestion) =>
			suggestion.suggestedRecipe !== FEATURE_COVERAGE_AUDIT_RECIPE ||
			suggestion.projectId === null ||
			!fresh.has(suggestion.projectId),
	);
}

export class DirectorFleetSummaryService {
	private readonly db: WebDatabase;
	private readonly getConfig: () => DirectorConfig;
	private readonly projectService: ProjectService;

	constructor(db: WebDatabase, projectService: ProjectService, getConfig: () => DirectorConfig) {
		this.db = db;
		this.getConfig = getConfig;
		this.projectService = projectService;
	}

	async getFleetSummary(): Promise<FleetSummary> {
		const { projects } = await this.projectService.listProjectListings();
		const activeProjects = projects.filter((entry) => !isArchivedProject(entry.summary));
		const auditsEnabled = this.getConfig().auditsEnabled ?? true;
		// Aggregate count instead of fetching rows: the previous .limit(1000) row
		// fetch silently capped the reported pending total at 1000. Only the count
		// is consumed, so an exact COUNT(*) is both accurate and cheaper.
		const pendingCountPromise = this.db
			.select({ value: count() })
			.from(suggestions)
			.where(eq(suggestions.status, 'pending'));
		const [pendingCountRows, coverageAges, prioritySummaries] = await Promise.all([
			pendingCountPromise,
			Promise.all(
				activeProjects.map((entry) => featureCoverageAuditAgeDays(entry.summary.path)),
			),
			Promise.resolve(
				activeProjects.map((entry) =>
					auditsEnabled
						? entry.prioritySummary
						: applyDirectorAuditPolicy(entry.summary, entry.prioritySummary, false),
				),
			),
		]);
		let completedFeatures = 0;
		let totalFeatures = 0;
		const rows: FleetSummaryProject[] = activeProjects.map((entry, index) => {
			const project = entry.summary;
			const lastRun = latestFileBackedRunResult(project.metadata);
			const prioritySummary = prioritySummaries[index]!;
			completedFeatures += project.featureStats.passing;
			totalFeatures += project.featureStats.total;
			const completion =
				project.featureStats.total === 0
					? 1
					: project.featureStats.passing / project.featureStats.total;
			const bySeverity = prioritySummary.backlog.audit.bySeverity;
			return {
				artifactCheck: project.metadata.artifactCheck,
				artifactHealth: project.artifactHealth,
				auditFindings: {
					bySeverity,
					total: Object.values(bySeverity).reduce((sum, count) => sum + count, 0),
				},
				auditHealth: prioritySummary.auditHealth,
				backlog: prioritySummary.backlog,
				completedCount: project.featureStats.passing,
				dependencyBlockedCount: project.featureStats.dependencyBlocked,
				featureCompletion: completion,
				featureCount: project.featureStats.total,
				featureCoverageAuditAgeDays: coverageAges[index] ?? null,
				lastRunResult: lastRun,
				phase: project.phase,
				priorityHealth: prioritySummary.priorityHealth,
				profile: project.metadata.profile,
				projectId: index + 1,
				projectName: project.name,
				slug: project.routeId,
			};
		});
		const priorityHealth = buildFleetPriorityHealth(rows);
		const featurePassRate =
			totalFeatures === 0 ? 100 : Math.round((completedFeatures / totalFeatures) * 100);
		// fleetHealthScore is the worst-project priority score (bucket ceiling minus penalty);
		// it is persisted via cycleService and used by director suggestions. It is NOT the
		// dashboard "Priority Health" headline — that uses featurePassRate.
		// Metric definitions of record: docs/reference/dashboard-metrics.md.
		const fleetHealthScore = priorityHealth.score;
		const suggestionsConfig = this.getConfig().director?.suggestions ?? {
			granularity: defaultDirectorSuggestionGranularity,
			maxPerBucket: defaultDirectorMaxPerBucket,
		};
		const prioritizedWork = sortPrioritizedWork(
			prioritySummaries.flatMap((summary) =>
				expandTargetedWork(summary.work, suggestionsConfig),
			),
		);
		const pendingCount = pendingCountRows[0]?.value ?? 0;
		return {
			aggregateErrors: {},
			fleetAggregations: {
				approvalCounts: { approved: 0, launched: 0, pending: pendingCount },
				featurePassRate,
				fleetHealthScore,
				priorityHealth,
				projectCount: activeProjects.length,
			},
			generatedAt: new Date().toISOString(),
			prioritizedWork,
			priorityOrder: directorPriorityOrder,
			projects: rows,
			signals: [],
			ttlSeconds: 900,
		};
	}
}
