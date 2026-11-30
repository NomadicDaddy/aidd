import type { ProjectAssuranceProfile } from 'aidd-shared';
import type { MaturityArtifactRef } from 'aidd-shared/metadata/maturity';

import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { ProjectArtifactCheckSummary } from '../../backend/src/types.ts';

import { createAuditFreshnessContext } from 'aidd-shared/metadata/audit-freshness';
import { MATURITY_STAGES } from 'aidd-shared/metadata/maturity';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import { computeMaturity, toMaturityBadge } from '../../backend/src/services/maturityCompute.ts';
import { gatherProjectMetadata } from '../../backend/src/services/projectMetadata.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { git } from './_helpers/working-tree-repo.ts';

// The producers of each maturity state, tested where the state is made rather than through a
// consumer's fixture: computeMaturity yields complete for a ladder whose every stage has its
// evidence, and the two fallbacks used when no score was computed yield unavailable.

const serverProfile: ProjectAssuranceProfile = {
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

const AUDIT = 'SECURITY';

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
			// Satisfied by the feature stats passed to computeMaturity below.
			return null;
		case 'synthetic-release':
			await git(projectDir, 'tag', 'v1.0.0');
			return null;
	}
}

/** A git project with evidence for every artifact on the ladder and a fresh report for one audit. */
async function completeLadderProject(projectDir: string): Promise<ProjectArtifactCheckSummary> {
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
	await new FileAiddStore(projectDir).writeAuditReport(AUDIT, `# ${AUDIT} done`);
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

describe('maturity producers', () => {
	test('computeMaturity calls a ladder with every stage evidenced complete, with no stage named', async () => {
		const projectDir = await testTempDir('aidd-maturity-complete-');
		const catalogDir = await testTempDir('aidd-maturity-catalog-');
		try {
			await mkdir(join(catalogDir, 'audits'), { recursive: true });
			await writeFile(join(catalogDir, 'audits', `${AUDIT}.md`), `# ${AUDIT}\n`);
			const artifactCheck = await completeLadderProject(projectDir);

			const maturity = await computeMaturity({
				artifactCheck,
				auditCatalogDir: catalogDir,
				auditCatalogNames: [AUDIT],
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
				latestProjectAuditRun: null,
				profile: serverProfile,
				projectDir,
			});

			// Every stage is complete from evidence, not from skips, and the audited stage holds
			// the one applicable audit rather than nothing.
			expect(maturity.skip).toEqual([]);
			expect(maturity.stages.map((stage) => [stage.id, stage.status])).toEqual(
				MATURITY_STAGES.map((stage) => [stage.id, 'complete']),
			);
			const audited = maturity.stages.find((stage) => stage.id === 'audited');
			expect(audited?.artifacts.map((artifact) => [artifact.label, artifact.status])).toEqual(
				[[AUDIT, 'fresh']],
			);
			expect(maturity.state).toBe('complete');
			expect(maturity.currentStageId).toBeNull();
			expect(maturity.currentStageLabel).toBeNull();
			expect(maturity.percent).toBe(100);
			const badge = toMaturityBadge(maturity);
			expect(badge.state).toBe('complete');
			expect(badge.currentStageId).toBeNull();
			expect(badge.percent).toBe(100);
		} finally {
			await removeTempTree(projectDir);
			await removeTempTree(catalogDir);
		}
	});

	test('project metadata gathered without a maturity context carries an unavailable badge', async () => {
		const projectDir = await testTempDir('aidd-maturity-unscored-');
		try {
			await mkdir(join(projectDir, '.aidd'), { recursive: true });
			const metadata = await gatherProjectMetadata(projectDir, new FileAiddStore(projectDir));
			expect(metadata.maturityDetail).toBeNull();
			expect(metadata.maturity.state).toBe('unavailable');
			expect(metadata.maturity.currentStageId).toBeNull();
		} finally {
			await removeTempTree(projectDir);
		}
	});

	test('project detail served without a maturity context reports the score as unavailable', async () => {
		const root = canonicalProjectPath(await testTempDir('aidd-maturity-detail-'));
		try {
			const projectDir = join(root, 'unscored');
			await mkdir(join(projectDir, '.aidd'), { recursive: true });
			await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
			const service = new ProjectService({
				allowedOrigins: [],
				allowedRoots: [root],
				allowRemote: false,
				autoChainLimit: 3,
				autoChainRuns: false,
				dataDir: join(root, 'data'),
				hostname: '127.0.0.1',
				ignoredFolders: ['.git', 'node_modules'],
				maxConcurrentRuns: 2,
				maxConcurrentRunsPerProject: 2,
				port: 3210,
				showSpernakitProject: false,
				spernakitFleetManifest: null,
				spernakitInitScript: null,
				spernakitTemplateRef: null,
				spernakitTemplateRepo: 'NomadicDaddy/spernakit',
				templates: [],
				traceDataMovement: false,
				useWorktrees: false,
			});
			const detail = await service.getProjectDetail(encodeProjectId(projectDir));
			expect(detail.maturityDetail.state).toBe('unavailable');
			expect(detail.maturityDetail.currentStageId).toBeNull();
			expect(detail.maturityDetail.stages).toEqual([]);
			expect(detail.metadata.maturity.state).toBe('unavailable');
		} finally {
			await removeTempTree(root);
		}
	});
});
