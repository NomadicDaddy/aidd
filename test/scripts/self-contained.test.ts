import { describe, expect, test } from 'bun:test';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { qcSteps } from '../_helpers/gate-config.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

// The scan reads every file git lists, about 3,900. The first read of a freshly added worktree's
// files is the slow part: 32.6 s on e834c66d (31.7 s on 5d11617c) against 1.0 s for the second
// read, unloaded (real-work-tests-carry-measured-limits, criteria 1 and 8). The runner's 15 s
// default cut that run short, so the whole-checkout test carries its own limit, over five times
// that first read.
const wholeCheckoutTimeoutMs = 180_000;

interface SelfContainedResult {
	exitCode: number;
	stderr: string;
	stdout: string;
}

async function runSelfContained(cwd: string): Promise<SelfContainedResult> {
	const toolPath = join(import.meta.dir, '..', '..', 'scripts', 'self-contained.ts');
	const proc = Bun.spawn(['bun', toolPath], {
		cwd,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	// Both pipes are read together: one left unread can fill and stall the child.
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { exitCode, stderr, stdout };
}

describe('self-contained tool', () => {
	test(
		'passes in the current repository',
		async () => {
			const { exitCode, stderr, stdout } = await runSelfContained(process.cwd());
			expect(stderr).toBe('');
			expect(stdout).toContain('aidd self-contained check passed.');
			expect(exitCode).toBe(0);
		},
		wholeCheckoutTimeoutMs,
	);

	test('fails with exact missing scaffolding file path', async () => {
		const tmp = await testTempDir('aidd-sc-test-');
		try {
			// Create minimal directory structure (no scaffolding files)
			for (const dir of [
				'backend',
				'cli',
				'shared',
				'test',
				'audits',
				'docs',
				'skills',
				'prompts',
				'scaffolding',
				'scripts',
			]) {
				await mkdir(join(tmp, dir), { recursive: true });
			}
			await writeFile(join(tmp, 'package.json'), '{}');
			await writeFile(join(tmp, 'tsconfig.json'), '{}');

			const { exitCode, stderr } = await runSelfContained(tmp);
			expect(exitCode).toBe(1);
			// Should mention each missing scaffolding file
			expect(stderr).toContain('scaffolding/.editorconfig');
			expect(stderr).toContain('scaffolding/.gitattributes');
			expect(stderr).toContain('scaffolding/.gitignore');
			expect(stderr).toContain('scaffolding/.prettierignore');
			expect(stderr).toContain('scaffolding/.prettierrc');
			expect(stderr).toContain('scaffolding/package.json');
			expect(stderr).toContain('scaffolding/scripts/require-bun.ts');
			expect(stderr).toContain('scaffolding/tsconfig.json');
		} finally {
			await removeTempTree(tmp);
		}
	});

	test('rejects stale active-runtime references', async () => {
		const tmp = await testTempDir('aidd-sc-test-');
		try {
			// Create minimal structure
			for (const dir of [
				'backend',
				'cli',
				'shared',
				'test',
				'audits',
				'docs',
				'skills',
				'prompts',
				'scaffolding',
				'scripts',
			]) {
				await mkdir(join(tmp, dir), { recursive: true });
			}
			await writeFile(join(tmp, 'package.json'), '{}');
			await writeFile(join(tmp, 'tsconfig.json'), '{}');

			// Create all scaffolding files
			const scaffoldingFiles = [
				'.editorconfig',
				'.gitattributes',
				'.gitignore',
				'.prettierignore',
				'.prettierrc',
			];
			for (const file of scaffoldingFiles) {
				await writeFile(join(tmp, 'scaffolding', file), '');
			}

			// Add a stale reference to aidd2 in cli/src/
			await mkdir(join(tmp, 'cli', 'src'), { recursive: true });
			await writeFile(
				join(tmp, 'cli', 'src', 'stale.ts'),
				'// path: D:\\applications\\aidd2\\src\\something.ts',
			);

			const { exitCode, stderr } = await runSelfContained(tmp);
			expect(exitCode).toBe(1);
			expect(stderr).toContain('aidd2');
		} finally {
			await removeTempTree(tmp);
		}
	});

	test('rejects references to an external source root in catalog files', async () => {
		const tmp = await testTempDir('aidd-sc-test-');
		try {
			for (const dir of [
				'backend',
				'cli',
				'shared',
				'test',
				'audits',
				'docs',
				'skills',
				'prompts',
				'scaffolding',
				'scripts',
			]) {
				await mkdir(join(tmp, dir), { recursive: true });
			}
			await writeFile(join(tmp, 'package.json'), '{}');
			await writeFile(join(tmp, 'tsconfig.json'), '{}');
			for (const file of [
				'.editorconfig',
				'.gitattributes',
				'.gitignore',
				'.prettierignore',
				'.prettierrc',
			]) {
				await writeFile(join(tmp, 'scaffolding', file), '');
			}
			await writeFile(
				join(tmp, 'skills', 'leak.md'),
				'Use d:/applications/ai/skills/source.md here.',
			);

			const { exitCode, stderr } = await runSelfContained(tmp);
			expect(exitCode).toBe(1);
			expect(stderr).toContain('D:\\applications\\ai');
			expect(stderr).toContain('skills/leak.md');
		} finally {
			await removeTempTree(tmp);
		}
	});

	test('rejects documentation dependencies on sibling workspace repositories', async () => {
		const tmp = await testTempDir('aidd-sc-test-');
		try {
			for (const dir of [
				'backend',
				'cli',
				'shared',
				'test',
				'audits',
				'docs',
				'skills',
				'prompts',
				'scaffolding',
				'scripts',
			]) {
				await mkdir(join(tmp, dir), { recursive: true });
			}
			await writeFile(join(tmp, 'package.json'), '{}');
			await writeFile(join(tmp, 'tsconfig.json'), '{}');
			for (const file of [
				'.editorconfig',
				'.gitattributes',
				'.gitignore',
				'.prettierignore',
				'.prettierrc',
			]) {
				await writeFile(join(tmp, 'scaffolding', file), '');
			}
			await writeFile(
				join(tmp, 'docs', 'leaks.md'),
				[
					'Read common/fleet-gate-layer-design.md.',
					'Read spernakit/docs/template/STACK.md.',
					'Read <applications-root>/ai/skills/example/SKILL.md.',
				].join('\n'),
			);
			await writeFile(join(tmp, 'audits', 'leaks.md'), 'Read <spernakit-root>/package.json.');

			const { exitCode, stderr } = await runSelfContained(tmp);
			expect(exitCode).toBe(1);
			expect(stderr).toContain('sibling common documentation');
			expect(stderr).toContain('unresolved Spernakit repository path');
			expect(stderr).toContain('unresolved audit root placeholder');
			expect(stderr).toContain('D:\\applications\\ai');
			expect(stderr).toContain('docs/leaks.md');
		} finally {
			await removeTempTree(tmp);
		}
	});

	test('rejects stale aidd-core command examples', async () => {
		const tmp = await testTempDir('aidd-sc-test-');
		try {
			for (const dir of [
				'backend',
				'cli',
				'shared',
				'test',
				'audits',
				'docs',
				'skills',
				'prompts',
				'scaffolding',
				'scripts',
			]) {
				await mkdir(join(tmp, dir), { recursive: true });
			}
			await writeFile(join(tmp, 'package.json'), '{}');
			await writeFile(join(tmp, 'tsconfig.json'), '{}');
			for (const file of [
				'.editorconfig',
				'.gitattributes',
				'.gitignore',
				'.prettierignore',
				'.prettierrc',
			]) {
				await writeFile(join(tmp, 'scaffolding', file), '');
			}
			await writeFile(join(tmp, 'skills', 'leak.md'), 'bun ./aidd/aidd-core/src/index.ts');

			const { exitCode, stderr } = await runSelfContained(tmp);
			expect(exitCode).toBe(1);
			expect(stderr).toContain('aidd-core');
			expect(stderr).toContain('skills/leak.md');
		} finally {
			await removeTempTree(tmp);
		}
	});
});

describe('self-contained package spec verification', () => {
	test('the smoke:qc gate includes bun run self-contained', async () => {
		const pkg = await Bun.file('package.json').json();
		expect(pkg.scripts['smoke:qc']).toBe('bun scripts/smokestack/smokestack.ts');
		expect(qcSteps().map((step) => step.run.join(' '))).toContain('bun run self-contained');
	});

	test('root package.json includes prettier-plugin-tailwindcss for frontend tailwind support', async () => {
		const raw = await Bun.file('package.json').text();
		expect(raw).toContain('prettier-plugin-tailwindcss');
	});

	test('root .prettierrc includes prettier-plugin-tailwindcss for frontend tailwind support', async () => {
		const raw = await Bun.file('.prettierrc').text();
		expect(raw).toContain('prettier-plugin-tailwindcss');
	});

	test('scaffolding/.prettierrc keeps tailwind plugin for generated projects', async () => {
		const raw = await Bun.file('scaffolding/.prettierrc').text();
		expect(raw).toContain('prettier-plugin-tailwindcss');
	});

	test('root .gitignore does not ignore scaffolding/', async () => {
		const raw = await Bun.file('.gitignore').text();
		// scaffolding/ should NOT be in gitignore as an active ignore rule
		const lines = raw.split('\n');
		const scaffoldingIgnore = lines.find(
			(line) => line.trim() === 'scaffolding/' || line.trim() === 'scaffolding',
		);
		expect(scaffoldingIgnore).toBeUndefined();
	});

	test('scaffolding files are visible to git status', async () => {
		const requiredScaffolding = [
			'scaffolding/.editorconfig',
			'scaffolding/.gitattributes',
			'scaffolding/.gitignore',
			'scaffolding/.prettierignore',
			'scaffolding/.prettierrc',
			'scaffolding/package.json',
			'scaffolding/scripts/require-bun.ts',
			'scaffolding/tsconfig.json',
		];
		for (const file of requiredScaffolding) {
			const exists = await Bun.file(file).exists();
			expect(exists).toBe(true);
		}
	});
});
