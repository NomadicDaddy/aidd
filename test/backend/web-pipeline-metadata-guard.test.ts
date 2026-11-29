import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import {
	captureWriteGuardSnapshot,
	diffWriteViolations,
	type WriteGuardSnapshot,
} from 'aidd-shared/pipeline/writeAllowlist';

import { testTempDir } from '../_helpers/temp.ts';

// The allowlist a metadata-only pipeline step runs under (stepRunner.ts).
const METADATA_ALLOWLIST = ['.aidd'];

async function git(cwd: string, ...args: string[]): Promise<void> {
	const proc = Bun.spawn(['git', ...args], {
		cwd,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const code = await proc.exited;
	if (code !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${await new Response(proc.stderr).text()}`);
	}
}

async function snapshot(dir: string): Promise<WriteGuardSnapshot> {
	const taken = await captureWriteGuardSnapshot(dir);
	if (!taken) throw new Error('Expected git snapshot');
	return taken;
}

async function violatingPaths(dir: string, baseline: WriteGuardSnapshot): Promise<string[]> {
	const violations = await diffWriteViolations(dir, METADATA_ALLOWLIST, baseline);
	if (!violations) throw new Error('Expected a violation list');
	return violations.map((violation) => violation.path);
}

describe('metadata-only pipeline guard', () => {
	test('returns null for directories that are not git repositories', async () => {
		const dir = await testTempDir('aidd-meta-guard-nogit-');
		expect(await captureWriteGuardSnapshot(dir)).toBeNull();
	});

	test('flags new dirt outside .aidd/ and ignores allowlisted or pre-existing dirt', async () => {
		const dir = await testTempDir('aidd-meta-guard-git-');
		await git(dir, 'init');
		// Pre-existing dirt belongs to the baseline, not the step under guard.
		await Bun.write(join(dir, 'pre-existing.txt'), 'before');
		const before = await snapshot(dir);

		await mkdir(join(dir, '.aidd'), { recursive: true });
		await Bun.write(join(dir, '.aidd', 'spec.md'), 'allowed write');
		await Bun.write(join(dir, 'src.ts'), 'violating write');

		expect(await violatingPaths(dir, before)).toEqual(['src.ts']);
	});

	test('reports no violations when only .aidd/ changed', async () => {
		const dir = await testTempDir('aidd-meta-guard-clean-');
		await git(dir, 'init');
		const before = await snapshot(dir);
		await mkdir(join(dir, '.aidd', 'reports'), { recursive: true });
		await Bun.write(join(dir, '.aidd', 'reports', 'intake.md'), 'report');
		expect(await violatingPaths(dir, before)).toEqual([]);
	});
});
