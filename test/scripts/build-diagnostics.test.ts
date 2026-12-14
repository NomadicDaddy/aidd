import { describe, expect, test } from 'bun:test';

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	BUILD_DIAGNOSTICS_RELATIVE_PATH,
	buildDiagnosticsPath,
	type DiagnosticsSinks,
	runWithBuildDiagnostics,
} from '../../scripts/lib/build-diagnostics.ts';

import { testTempDir } from '../_helpers/temp.ts';

async function createBuildProject(): Promise<string> {
	const root = await testTempDir('aidd-build-diagnostics-');
	await writeFile(join(root, 'package.json'), '{"name":"fixture"}\n');
	return root;
}

function git(root: string, args: string[]): string {
	const run = Bun.spawnSync(['git', '-C', root, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
	return run.stdout.toString().trim();
}

/** A fixture that is a git checkout with one commit, so a revision exists to be recorded. */
async function createCommittedProject(): Promise<{ revision: string; root: string }> {
	const root = await createBuildProject();
	git(root, ['init', '--quiet']);
	git(root, ['add', 'package.json']);
	git(root, [
		'-c',
		'user.name=fixture',
		'-c',
		'user.email=fixture@example.invalid',
		'-c',
		'commit.gpgsign=false',
		'commit',
		'--quiet',
		'--no-verify',
		'-m',
		'fixture',
	]);
	return { revision: git(root, ['rev-parse', 'HEAD']), root };
}

function createSink(): { text: () => string; write: (chunk: Uint8Array) => boolean } {
	const decoder = new TextDecoder();
	let text = '';
	return {
		text: () => text,
		write: (chunk: Uint8Array) => {
			text += decoder.decode(chunk);
			return true;
		},
	};
}

function createSinks(): { sinks: DiagnosticsSinks; stderr: () => string; stdout: () => string } {
	const stderr = createSink();
	const stdout = createSink();
	return { sinks: { stderr, stdout }, stderr: stderr.text, stdout: stdout.text };
}

/** Inline Bun, so the capture runs a real subprocess with real streams. */
function inline(source: string): string[] {
	return ['bun', '-e', source];
}

async function readDiagnostics(root: string): Promise<string> {
	return await readFile(buildDiagnosticsPath(root), 'utf8');
}

describe('build:frontend gate diagnostics', () => {
	test('captures a successful build to the artifact while still printing it', async () => {
		const { revision, root } = await createCommittedProject();
		const { sinks, stdout } = createSinks();

		const exitCode = await runWithBuildDiagnostics(
			inline('console.log("vite v7 building for production")'),
			root,
			sinks,
		);
		const artifact = await readDiagnostics(root);

		expect(exitCode).toBe(0);
		expect(stdout()).toContain('vite v7 building for production');
		expect(artifact).toContain('vite v7 building for production');
		expect(artifact).toContain('# exit-status: success (exit code 0)');
		expect(artifact).toContain('# command: bun -e');
		expect(artifact).toContain(`# revision: ${revision}\n`);
		expect(artifact).toMatch(/# timestamp: \d{4}-\d{2}-\d{2}T[\d:.]+Z\n/);
	});

	test('says the revision is unavailable outside a git checkout', async () => {
		const root = await createBuildProject();

		await runWithBuildDiagnostics(inline('console.log("built")'), root, createSinks().sinks);

		expect(await readDiagnostics(root)).toContain('# revision: unavailable\n');
	});

	test('retains stderr diagnostics the console would otherwise scroll past', async () => {
		const root = await createBuildProject();
		const { sinks, stderr, stdout } = createSinks();

		await runWithBuildDiagnostics(
			inline(
				'console.log("built in 4.20s"); console.error("warning: \\"as\\" is deprecated")',
			),
			root,
			sinks,
		);
		const artifact = await readDiagnostics(root);
		const stderrSection = artifact.slice(artifact.indexOf('--- stderr ---'));

		expect(stderr()).toContain('warning: "as" is deprecated');
		expect(stdout()).not.toContain('warning: "as" is deprecated');
		expect(stderrSection).toContain('warning: "as" is deprecated');
		expect(artifact.slice(0, artifact.indexOf('--- stderr ---'))).toContain('built in 4.20s');
	});

	test('retains the artifact for a failed build, which is when it matters most', async () => {
		const root = await createBuildProject();
		const { sinks } = createSinks();

		const exitCode = await runWithBuildDiagnostics(
			inline('console.error("[vite]: Rollup failed to resolve import"); process.exit(1)'),
			root,
			sinks,
		);
		const artifact = await readDiagnostics(root);

		expect(exitCode).toBe(1);
		expect(artifact).toContain('# exit-status: failure (exit code 1)');
		expect(artifact).toContain('[vite]: Rollup failed to resolve import');
	});

	test('writes beneath the data tree, which no cached gate step hashes', () => {
		expect(BUILD_DIAGNOSTICS_RELATIVE_PATH.replaceAll('\\', '/')).toBe(
			'data/smoke-qc/build-frontend.log',
		);
	});
});
