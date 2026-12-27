import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { validateFreshRelease } from '../../scripts/lib/fresh-release/validation.ts';
import { assertVersionParity, readVersionInfo } from '../../scripts/lib/release/common.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

const roots: string[] = [];

async function seedRoot(extraFiles: Record<string, string> = {}): Promise<string> {
	const root = await testTempDir('aidd-fresh-release-');
	roots.push(root);
	await mkdir(join(root, 'docs'), { recursive: true });
	await writeFile(join(root, 'package.json'), '{"version":"3.0.0"}\n');
	await writeFile(join(root, 'VERSION'), '3.0.0\n');
	await writeFile(
		join(root, 'docs', 'CHANGELOG.md'),
		'# Changelog\n\n## [3.0.0] - 2026-08-15\n\n- Baseline.\n',
	);
	for (const [path, content] of Object.entries(extraFiles)) {
		await mkdir(join(root, path, '..'), { recursive: true });
		await writeFile(join(root, path), content);
	}
	const init = Bun.spawnSync(['git', '-C', root, 'init', '--quiet'], { windowsHide: true });
	if (init.exitCode !== 0) throw new Error('git init failed');
	const add = Bun.spawnSync(['git', '-C', root, 'add', '.'], { windowsHide: true });
	if (add.exitCode !== 0) throw new Error('git add failed');
	return root;
}

afterEach(async () => {
	for (const root of roots.splice(0)) await removeTempTree(root);
});

describe('fresh release baseline validation', () => {
	test('accepts the baseline and generic dependency/API versions', async () => {
		const root = await seedRoot({
			'.github/workflows/ci.yml': 'uses: vendor/action@sha # v2.2.0\n',
			'docs/api.md': 'This API follows protocol v2.4.0.\n',
			'docs/reference/coderabbit.md': "CodeRabbit's paid plans cover third-party usage.\n",
		});
		expect(await validateFreshRelease(root)).toEqual([]);
	});

	test('rejects paid or gated aidd variants in public copy', async () => {
		const root = await seedRoot({
			'README.md': 'Upgrade to aidd Pro.\n',
			'docs/reference/licensing.md': 'A paid edition is available.\n',
			'frontend/content/docs/plans.md': 'aidd has pricing tiers.\n',
		});
		const issues = await validateFreshRelease(root);
		expect(issues).toContain('README.md: references a paid or gated aidd product variant');
		expect(issues).toContain(
			'docs/reference/licensing.md: references a paid or gated aidd product variant',
		);
		expect(issues).toContain(
			'frontend/content/docs/plans.md: references a paid or gated aidd product variant',
		);
	});

	test('reads a file whose name git quotes', async () => {
		const root = await seedRoot({ 'docs/caf\u00e9.md': 'Upgrade to aidd Pro.\n' });
		expect(await validateFreshRelease(root)).toEqual([
			'docs/caf\u00e9.md: references a paid or gated aidd product variant',
		]);
	});

	test('rejects a pre-baseline artifact name and changelog entry', async () => {
		const root = await seedRoot({
			'docs/old.md': 'Download aidd-v2.140.0-bun-windows-x64-modern.zip.\n',
		});
		await writeFile(
			join(root, 'docs', 'CHANGELOG.md'),
			'# Changelog\n\n## [3.0.0]\n\n## [2.140.0]\n',
		);
		const issues = await validateFreshRelease(root);
		expect(issues.join('\n')).toContain('pre-baseline aidd release 2.140.0');
		expect(issues.join('\n')).toContain('contains pre-baseline release 2.140.0');
		expect(issues.join('\n')).toContain('references retired binary distribution');
	});

	test('rejects binary distribution files and public install instructions', async () => {
		const root = await seedRoot({
			'.dockerignore': 'dist/\n',
			'docs/reference/deployment.md': 'Download the standalone zip and SHA256SUMS.txt.\n',
		});
		const issues = await validateFreshRelease(root);
		expect(issues.join('\n')).toContain(
			'.dockerignore: retired binary or container distribution artifact is tracked',
		);
		expect(issues.join('\n')).toContain(
			'docs/reference/deployment.md: references retired binary distribution',
		);
	});

	test('accepts release history from the public baseline through the current version', async () => {
		const root = await seedRoot({
			'package.json': '{"version":"3.1.0"}\n',
			VERSION: '3.1.0\n',
			'docs/CHANGELOG.md': '# Changelog\n\n## [3.1.0]\n\n## [3.0.1]\n\n## [3.0.0]\n',
		});
		expect(await validateFreshRelease(root)).toEqual([]);
	});

	test('a heading-shaped line in a fence is not a release entry', async () => {
		// Morticia #100054, Roger #100055: fresh-release reads the same parsed headings as parity,
		// so a fenced quote of the newest heading is neither a duplicate nor out of order.
		const fenced = '## [Unreleased]\n\n```\n## [3.1.0] - fake\n## [9.9.9] - fake\n```\n\n';
		const root = await seedRoot({
			'package.json': '{"version":"3.1.0"}\n',
			VERSION: '3.1.0\n',
			'docs/CHANGELOG.md': `# Changelog\n\n${fenced}## [3.1.0]\n\n## [3.0.0]\n`,
		});
		expect(await validateFreshRelease(root)).toEqual([]);
	});

	test('passes over a leading [Unreleased] section, and rejects one anywhere else', async () => {
		const unreleased = '## [Unreleased]\n\n### Fixed\n\n- Not stamped yet.\n\n';
		const leading = await seedRoot({
			'package.json': '{"version":"3.1.0"}\n',
			VERSION: '3.1.0\n',
			'docs/CHANGELOG.md': `# Changelog\n\n${unreleased}## [3.1.0]\n\n## [3.0.0]\n`,
		});
		expect(await validateFreshRelease(leading)).toEqual([]);
		const info = await readVersionInfo(leading);
		expect(info.changelogVersion).toBe('3.1.0');
		expect(assertVersionParity(info)).toEqual([]);

		const misplaced = await seedRoot({
			'package.json': '{"version":"3.1.0"}\n',
			VERSION: '3.1.0\n',
			'docs/CHANGELOG.md': `# Changelog\n\n## [3.1.0]\n\n${unreleased}## [3.0.0]\n`,
		});
		expect((await validateFreshRelease(misplaced)).join('\n')).toContain(
			'[Unreleased] must be the first section',
		);
		// check:version-parity refuses it on its own, not only through fresh-release (Roger #38866).
		await expect(readVersionInfo(misplaced)).rejects.toThrow(
			'[Unreleased] must be the first section',
		);
	});

	test('rejects duplicate or out-of-order release entries', async () => {
		const root = await seedRoot();
		await writeFile(
			join(root, 'docs', 'CHANGELOG.md'),
			'# Changelog\n\n## [3.0.0]\n\n## [3.0.1]\n',
		);
		expect((await validateFreshRelease(root)).join('\n')).toContain(
			'release entries must be unique and newest first',
		);
		await writeFile(join(root, 'docs', 'CHANGELOG.md'), '## [3.0.0]\n\n## [3.0.0]\n');
		expect((await validateFreshRelease(root)).join('\n')).toContain(
			'release entries must be unique and newest first',
		);
	});

	test('requires the current version to head the changelog', async () => {
		const root = await seedRoot({ 'package.json': '{"version":"3.0.1"}\n' });
		expect((await validateFreshRelease(root)).join('\n')).toContain(
			'must start with the 3.0.1 release entry',
		);
	});
});
