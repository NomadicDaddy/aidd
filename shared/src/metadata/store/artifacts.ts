import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { detectInitialPhase, type InitialPhase } from '../onboarding.ts';

export type ArtifactSeverity = 'optional' | 'recommended' | 'required';

export interface ArtifactStatus {
	ageDays: null | number;
	exists: boolean;
	freshness: 'fresh' | 'missing' | 'stale';
	label: string;
	mtime: null | string;
	path: string;
	severity: ArtifactSeverity;
	sizeBytes: number;
}

export interface ArtifactCheckResult {
	artifacts: ArtifactStatus[];
	checkedAt: string;
	missing: string[];
	path: string;
	phase: InitialPhase;
	// True when the project has not reached the coding phase yet (initializer/onboarding). In that
	// state a missing required artifact — spec.md above all — is expected, so the check stays green.
	preOnboarding: boolean;
	staleThresholdDays: number;
	summary: {
		fresh: number;
		missing: number;
		present: number;
		requiredMissing: number;
		stale: number;
		total: number;
	};
	valid: boolean;
}

/**
 * Checks a project's artifacts on disk without writing anything. The web panel's projects list
 * runs this on every listing, where a write would change the project and its cache key.
 * @param projectDir The project root.
 * @param metadataDir The project's `.aidd` directory, where `runArtifactCheck` writes the result.
 * @returns The check, with `path` naming where `runArtifactCheck` would write it.
 */
export async function computeArtifactCheck(
	projectDir: string,
	metadataDir: string,
): Promise<ArtifactCheckResult> {
	const checkedAt = new Date();
	const [artifacts, phase] = await Promise.all([
		collectArtifactStatuses(projectDir, checkedAt),
		detectInitialPhase(projectDir),
	]);
	const missing = artifacts
		.filter((artifact) => !artifact.exists && artifact.severity === 'required')
		.map((artifact) => artifact.label);
	// A pre-onboarding codebase (fresh ingest of an existing app) has no spec.md yet — onboarding
	// creates it later. Reporting that as a hard failure breaks every clean intake, the exact
	// projects intake exists for. Missing required artifacts are informational until the project
	// reaches the coding phase; a genuinely broken aidd-native project (phase 'coding') still fails.
	const preOnboarding = phase !== 'coding';
	return {
		artifacts,
		checkedAt: checkedAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
		missing,
		path: join(metadataDir, '.artifacts-check.json'),
		phase,
		preOnboarding,
		staleThresholdDays: 30,
		summary: {
			fresh: artifacts.filter((artifact) => artifact.freshness === 'fresh').length,
			missing: artifacts.filter((artifact) => !artifact.exists).length,
			present: artifacts.filter((artifact) => artifact.exists).length,
			requiredMissing: missing.length,
			stale: artifacts.filter((artifact) => artifact.freshness === 'stale').length,
			total: artifacts.length,
		},
		valid: preOnboarding || missing.length === 0,
	};
}

/**
 * Checks a project's artifacts and writes the result to `.aidd/.artifacts-check.json`.
 * @param projectDir The project root.
 * @param metadataDir The project's `.aidd` directory.
 * @returns The check that was written.
 */
export async function runArtifactCheck(
	projectDir: string,
	metadataDir: string,
): Promise<ArtifactCheckResult> {
	const result = await computeArtifactCheck(projectDir, metadataDir);
	await saveArtifactCheck(projectDir, metadataDir, result);
	return result;
}

/**
 * Writes a computed check to `.aidd/.artifacts-check.json`.
 * @param projectDir The project root.
 * @param metadataDir The project's `.aidd` directory.
 * @param result The check to save, from computeArtifactCheck.
 */
export async function saveArtifactCheck(
	projectDir: string,
	metadataDir: string,
	result: ArtifactCheckResult,
): Promise<void> {
	const file = {
		artifacts: Object.fromEntries(
			result.artifacts.map((artifact) => [
				artifact.label,
				{
					ageDays: artifact.ageDays,
					exists: artifact.exists,
					freshness: artifact.freshness,
					mtime: artifact.mtime,
					path: artifact.path,
					severity: artifact.severity,
					sizeBytes: artifact.sizeBytes,
				},
			]),
		),
		checkedAt: result.checkedAt,
		phase: result.phase,
		preOnboarding: result.preOnboarding,
		project: projectDir,
		staleThresholdDays: result.staleThresholdDays,
		summary: result.summary,
	};
	await mkdir(metadataDir, { recursive: true });
	await writeFile(result.path, `${JSON.stringify(file, null, 2)}\n`);
}

async function collectArtifactStatuses(
	projectDir: string,
	checkedAt: Date,
): Promise<ArtifactStatus[]> {
	const catalog: { label: string; path: string; severity: ArtifactSeverity }[] = [
		{ label: 'CONTEXT.md', path: 'CONTEXT.md', severity: 'required' },
		{ label: 'spec.md', path: '.aidd/spec.md', severity: 'required' },
		{ label: 'assertions.md', path: '.aidd/assertions.md', severity: 'recommended' },
		{
			label: 'project-structure.md',
			path: '.aidd/project-structure.md',
			severity: 'recommended',
		},
		{ label: 'project.md', path: '.aidd/project.md', severity: 'recommended' },
		{ label: 'roadmap.json', path: '.aidd/roadmap.json', severity: 'recommended' },
		{
			label: 'project-profile.json',
			path: '.aidd/project-profile.json',
			severity: 'recommended',
		},
		{ label: 'screen-map.md', path: '.aidd/screen-map.md', severity: 'recommended' },
		{
			label: 'testing-scenarios.md',
			path: '.aidd/testing-scenarios.md',
			severity: 'recommended',
		},
		{ label: 'questions.md', path: '.aidd/questions.md', severity: 'optional' },
		{ label: 'responses.md', path: '.aidd/responses.md', severity: 'optional' },
		{ label: 'responses/', path: '.aidd/responses', severity: 'optional' },
	];
	const now = checkedAt.getTime();
	return await Promise.all(
		catalog.map(async (entry) => {
			const fullPath = join(projectDir, entry.path);
			try {
				const stats = await stat(fullPath);
				const ageDays = Math.floor((now - stats.mtime.getTime()) / 86_400_000);
				const freshness = ageDays > 30 ? 'stale' : 'fresh';
				return {
					...entry,
					ageDays,
					exists: true,
					freshness,
					mtime: stats.mtime.toISOString().replace(/\.\d{3}Z$/, 'Z'),
					sizeBytes: stats.isDirectory() ? 0 : stats.size,
				} satisfies ArtifactStatus;
			} catch {
				return {
					...entry,
					ageDays: null,
					exists: false,
					freshness: 'missing',
					mtime: null,
					sizeBytes: 0,
				} satisfies ArtifactStatus;
			}
		}),
	);
}
