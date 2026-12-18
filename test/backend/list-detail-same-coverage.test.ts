import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { canonicalProjectPath, encodeProjectId } from '../../backend/src/paths.ts';
import { computeProjectFingerprint } from '../../backend/src/services/project/metadataFingerprint.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { testTempDir } from '../_helpers/temp.ts';
import {
	completeLadderProject,
	LADDER_AUDIT,
	writeAuditCatalog,
} from './_helpers/maturity-ladder.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// Jimmy's frames showed one project at 9/36 on its page and 4/36 on the dashboard: the detail
// ran a fresh artifact check while the list read `.artifacts-check.json`, which only
// `aidd --check-artifacts` writes. Both now check the disk, so a project has one figure.

function service(root: string): ProjectService {
	const projects = new ProjectService({
		allowedOrigins: [],
		allowedRoots: [root],
		allowRemote: false,
		autoChainLimit: 3,
		autoChainRuns: false,
		dataDir: join(root, 'data'),
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules', 'data'],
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
	return projects;
}

async function readBoth(projects: ProjectService, projectDir: string) {
	const list = await projects.listProjects();
	const row = list.projects.find((project) => project.path === projectDir);
	const detail = await projects.getProjectDetail(encodeProjectId(projectDir));
	return { detail, row };
}

describe('the projects list and the project detail', () => {
	test('give one coverage figure for a project with no cached artifact check', async () => {
		const root = canonicalProjectPath(await testTempDir('aidd-list-detail-'));
		const catalogDir = await testTempDir('aidd-list-detail-catalog-');
		try {
			const projectDir = join(root, 'agree');
			await mkdir(projectDir, { recursive: true });
			await completeLadderProject(projectDir);
			await writeAuditCatalog(catalogDir, [LADDER_AUDIT]);
			// The case under test: nothing has written the cache file.
			await expect(
				stat(join(projectDir, '.aidd', '.artifacts-check.json')),
			).rejects.toThrow();
			const projects = service(root);
			projects.setMaturityContext({
				auditCatalogDir: catalogDir,
				auditCatalogNames: [LADDER_AUDIT],
			});

			const first = await readBoth(projects, projectDir);
			expect(first.row?.metadata.maturity.coverage).toEqual(
				first.detail.maturityDetail.coverage,
			);
			// Health stays on the saved snapshot, which the Director ranks by: none was saved before
			// the list read, so the row says unknown.
			expect(first.row?.artifactHealth).toBe('unknown');

			// An artifact goes stale in place: no file is added or removed, so only the artifacts'
			// own freshness and stat can move the fingerprint the listing cache is keyed on.
			const before = await computeProjectFingerprint(projectDir);
			const old = new Date(Date.now() - 60 * 86_400_000);
			await utimes(join(projectDir, '.aidd', 'assertions.md'), old, old);
			expect(await computeProjectFingerprint(projectDir)).not.toBe(before);
		} finally {
			await removeTempTree(root);
			await removeTempTree(catalogDir);
		}
	});

	test('a Waive shows on the next list read, as it does on the detail', async () => {
		const root = canonicalProjectPath(await testTempDir('aidd-list-waive-'));
		const catalogDir = await testTempDir('aidd-list-waive-catalog-');
		try {
			const projectDir = join(root, 'waive');
			await mkdir(projectDir, { recursive: true });
			await completeLadderProject(projectDir);
			await writeAuditCatalog(catalogDir, [LADDER_AUDIT]);
			const projects = service(root);
			projects.setMaturityContext({
				auditCatalogDir: catalogDir,
				auditCatalogNames: [LADDER_AUDIT],
			});
			const first = await readBoth(projects, projectDir);
			// Warm the list cache on the detail's snapshot, so only invalidation can refresh it.
			await projects.listProjects();
			const slug = first.detail.maturityDetail.stages[0]?.artifacts[0]?.slug ?? '';
			expect(slug).not.toBe('');

			await projects.updateMaturityWaiver(encodeProjectId(projectDir), {
				slug,
				state: 'deferred',
				text: 'Later milestone',
			});

			const list = await projects.listProjects();
			const row = list.projects.find((project) => project.path === projectDir);
			expect(row?.metadata.maturity.coverage.deferred).toBe(
				first.detail.maturityDetail.coverage.deferred + 1,
			);
			const detail = await projects.getProjectDetail(encodeProjectId(projectDir));
			expect(row?.metadata.maturity.coverage).toEqual(detail.maturityDetail.coverage);
		} finally {
			await removeTempTree(root);
			await removeTempTree(catalogDir);
		}
	});

	test('the list checks the disk without writing the cache file; the detail view writes it', async () => {
		const root = canonicalProjectPath(await testTempDir('aidd-list-nowrite-'));
		try {
			const projectDir = join(root, 'quiet');
			const keptDir = join(root, 'kept');
			await mkdir(join(projectDir, '.aidd'), { recursive: true });
			await mkdir(join(keptDir, '.aidd'), { recursive: true });
			const cache = join(projectDir, '.aidd', '.artifacts-check.json');
			const keptCache = join(keptDir, '.aidd', '.artifacts-check.json');
			await writeFile(keptCache, '{"checkedAt":"kept"}\n');
			const keptStat = await stat(keptCache);
			const projects = service(root);

			await projects.listProjects();
			await computeProjectFingerprint(projectDir);
			await expect(stat(cache)).rejects.toThrow();
			// A snapshot already there is left exactly as it was.
			expect(await readFile(keptCache, 'utf8')).toBe('{"checkedAt":"kept"}\n');
			expect((await stat(keptCache)).mtimeMs).toBe(keptStat.mtimeMs);

			await projects.getProjectDetail(encodeProjectId(projectDir));
			expect(await stat(cache)).toBeTruthy();
		} finally {
			await removeTempTree(root);
		}
	});

	test('a detail view whose save fails keeps the check it made', async () => {
		const root = canonicalProjectPath(await testTempDir('aidd-list-savefail-'));
		const catalogDir = await testTempDir('aidd-list-savefail-catalog-');
		const projectDir = join(root, 'locked');
		const cache = join(projectDir, '.aidd', '.artifacts-check.json');
		try {
			await mkdir(projectDir, { recursive: true });
			await completeLadderProject(projectDir);
			await writeAuditCatalog(catalogDir, [LADDER_AUDIT]);
			const projects = service(root);
			projects.setMaturityContext({
				auditCatalogDir: catalogDir,
				auditCatalogNames: [LADDER_AUDIT],
			});
			// The first view saves a snapshot; then it is made read-only, as in a read-only checkout.
			const saved = await projects.getProjectDetail(encodeProjectId(projectDir));
			await chmod(cache, 0o444);
			// An artifact goes stale on disk, so the snapshot no longer says what is there.
			const old = new Date(Date.now() - 60 * 86_400_000);
			await utimes(join(projectDir, '.aidd', 'assertions.md'), old, old);
			await expect(writeFile(cache, '{}')).rejects.toThrow();

			const { detail, row } = await readBoth(projects, projectDir);
			expect(detail.maturityDetail.coverage.stale).toBe(
				saved.maturityDetail.coverage.stale + 1,
			);
			expect(row?.metadata.maturity.coverage).toEqual(detail.maturityDetail.coverage);
		} finally {
			await chmod(cache, 0o644).catch(() => undefined);
			await removeTempTree(root);
			await removeTempTree(catalogDir);
		}
	});
});
