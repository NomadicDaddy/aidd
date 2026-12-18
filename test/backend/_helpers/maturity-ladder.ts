import type { ProjectAssuranceProfile } from 'aidd-shared';
import type { MaturityArtifactRef } from 'aidd-shared/metadata/maturity';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { ProjectArtifactCheckSummary } from '../../../backend/src/types.ts';

import { createAuditFreshnessContext } from 'aidd-shared/metadata/audit-freshness';
import { MATURITY_STAGES } from 'aidd-shared/metadata/maturity';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { computeMaturity } from '../../../backend/src/services/maturityCompute.ts';
import { git } from './working-tree-repo.ts';

// A project whose every maturity artifact has real evidence on disk, for tests that score the
// whole ladder through computeMaturity rather than through a consumer's fixture.

export const serverProfile: ProjectAssuranceProfile = {
	authMode: 'login',
	bucket: 'internet_single_org',
	criticality: 'operational',
	dataSensitivity: 'personal',
	deployment: 'public_server',
	derivesFromTemplate: 'none',
	externalIntegrations: 'none',
	hasCliBinary: 'none',
	publishesReleaseArchives: 'none',
	shipsContainerImage: 'none',
	source: 'explicit',
	updatedAt: '2026-11-30T00:00:00.000Z',
};

export const LADDER_AUDIT = 'SECURITY';

/**
 * Writes real evidence for one non-audit artifact of the ladder and returns its catalog record, if
 * it is a catalog artifact. The switch is exhaustive, so a new artifact kind fails to compile here
 * instead of leaving this fixture short of a complete ladder.
 */
async function writeEvidence(
	projectDir: string,
	ref: MaturityArtifactRef,
): Promise<ProjectArtifactCheckSummary['artifacts'][number] | null> {
	switch (ref.kind) {
		case 'audit-dynamic':
			return null;
		case 'catalog': {
			const path = join(projectDir, '.aidd', ref.slug);
			await writeFile(path, `${ref.slug}\n`);
			return {
				ageDays: 0,
				exists: true,
				freshness: 'fresh',
				label: ref.slug,
				mtime: new Date().toISOString(),
				path,
				severity: 'required',
				sizeBytes: ref.slug.length + 1,
			};
		}
		case 'fs-any': {
			const first = ref.relativePaths?.find((path) => !path.includes('/'));
			if (!first) throw new Error(`${ref.slug} has no single-file path to write`);
			await writeFile(join(projectDir, first), 'evidence\n');
			return null;
		}
		case 'fs-dir':
			await mkdir(join(projectDir, ref.relativePath ?? ref.slug), { recursive: true });
			await writeFile(join(projectDir, ref.relativePath ?? ref.slug, 'index.md'), '# Docs\n');
			return null;
		case 'fs-file': {
			const path = join(projectDir, ref.relativePath ?? ref.slug);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, `${ref.slug}\n`);
			return null;
		}
		case 'synthetic-changelog':
			await writeFile(
				join(projectDir, '.aidd', 'CHANGELOG.md'),
				'# Changelog\n\n- First entry.\n',
			);
			return null;
		case 'synthetic-feature':
			// Satisfied by the feature stats passed to computeMaturity.
			return null;
		case 'synthetic-release':
			await git(projectDir, 'tag', 'v1.0.0');
			return null;
	}
}

/** A git project with evidence for every artifact on the ladder and a fresh report for one audit. */
export async function completeLadderProject(
	projectDir: string,
): Promise<ProjectArtifactCheckSummary> {
	await git(projectDir, 'init');
	await git(projectDir, 'config', 'user.email', 'aidd-test@example.invalid');
	await git(projectDir, 'config', 'user.name', 'aidd Test');
	await git(projectDir, 'config', 'core.hooksPath', join(projectDir, '.git', 'no-hooks'));
	await writeFile(join(projectDir, 'package.json'), '{"name":"complete-ladder"}\n');
	await git(projectDir, 'add', 'package.json');
	await git(projectDir, 'commit', '-m', 'chore: init');
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	const artifacts: ProjectArtifactCheckSummary['artifacts'] = [];
	for (const stage of MATURITY_STAGES) {
		for (const ref of stage.artifacts) {
			const record = await writeEvidence(projectDir, ref);
			if (record) artifacts.push(record);
		}
	}
	await new FileAiddStore(projectDir).writeAuditReport(LADDER_AUDIT, `# ${LADDER_AUDIT} done`);
	const count = artifacts.length;
	return {
		artifacts,
		checkedAt: new Date().toISOString(),
		staleThresholdDays: 30,
		summary: {
			fresh: count,
			missing: 0,
			present: count,
			requiredMissing: 0,
			stale: 0,
			total: count,
		},
	};
}

/** Writes a one-audit catalog into `catalogDir` for the given audit names. */
export async function writeAuditCatalog(catalogDir: string, names: string[]): Promise<void> {
	await mkdir(join(catalogDir, 'audits'), { recursive: true });
	for (const name of names) {
		await writeFile(join(catalogDir, 'audits', `${name}.md`), `# ${name}\n`);
	}
}

/** Scores a ladder project against a catalog of the given audits, with one open feature. */
export async function computeLadder(
	projectDir: string,
	catalogDir: string,
	artifactCheck: ProjectArtifactCheckSummary,
	auditNames: string[] = [LADDER_AUDIT],
): ReturnType<typeof computeMaturity> {
	return computeMaturity({
		artifactCheck,
		auditCatalogDir: catalogDir,
		auditCatalogNames: auditNames,
		auditCompletions: new Map(),
		auditFreshnessContext: createAuditFreshnessContext(),
		featureStats: {
			closed: 0,
			deferred: 0,
			dependencyBlocked: 0,
			failing: 0,
			open: 1,
			passing: 0,
			total: 1,
			waitingApproval: 0,
		},
		interview: null,
		profile: serverProfile,
		projectDir,
	});
}
