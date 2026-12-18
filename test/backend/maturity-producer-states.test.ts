import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MATURITY_STAGES } from 'aidd-shared/metadata/maturity';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import { toMaturityBadge } from '../../backend/src/services/maturityCompute.ts';
import { gatherProjectMetadata } from '../../backend/src/services/projectMetadata.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { testTempDir } from '../_helpers/temp.ts';
import {
	completeLadderProject,
	computeLadder,
	LADDER_AUDIT,
	writeAuditCatalog,
} from './_helpers/maturity-ladder.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// The producers of each maturity state, tested where the state is made rather than through a
// consumer's fixture: computeMaturity yields complete for a ladder whose every stage has its
// evidence, and the two fallbacks used when no score was computed yield unavailable.

describe('maturity producers', () => {
	test('computeMaturity calls a ladder with every stage evidenced complete, with no stage named', async () => {
		const projectDir = await testTempDir('aidd-maturity-complete-');
		const catalogDir = await testTempDir('aidd-maturity-catalog-');
		try {
			await writeAuditCatalog(catalogDir, [LADDER_AUDIT]);
			const artifactCheck = await completeLadderProject(projectDir);

			const maturity = await computeLadder(projectDir, catalogDir, artifactCheck);

			// Every stage is complete from evidence, not from waivers, and the audited stage holds
			// the one applicable audit rather than nothing.
			expect(maturity.coverage.notApplicable).toBe(0);
			expect(maturity.coverage.deferred).toBe(0);
			expect(maturity.coverage.covered).toBe(maturity.coverage.applicable);
			expect(maturity.stages.map((stage) => [stage.id, stage.status])).toEqual(
				MATURITY_STAGES.map((stage) => [stage.id, 'complete']),
			);
			const audited = maturity.stages.find((stage) => stage.id === 'audited');
			expect(audited?.artifacts.map((artifact) => [artifact.label, artifact.status])).toEqual(
				[[LADDER_AUDIT, 'fresh']],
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
			expect(detail.maturityDetail.coverage.applicable).toBe(0);
			expect(detail.metadata.maturity.state).toBe('unavailable');
		} finally {
			await removeTempTree(root);
		}
	});
});
