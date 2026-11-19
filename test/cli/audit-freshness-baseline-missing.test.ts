import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	createAuditFreshnessContext,
	evaluateAuditReportFreshness,
	prependAuditReportMetadata,
} from 'aidd-shared/metadata/audit-freshness';

import { auditReportFreshness } from '../../backend/src/services/audit/auditReportFreshness.ts';
import { testTempRoot } from '../_helpers/temp.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

// A report whose baseline commit has gone from a working repository, as after repose's history
// rewrite: its change since the report is real but cannot be counted, so it reads stale with
// 'baseline_missing' whatever its age. Every other git failure keeps the age-only fallback
// (remediation-20261105-audit-freshness-unresolvable-baseline-is-not-fresh).

const rootDir = join(testTempRoot, 'aidd-audit-freshness-baseline-missing');
const now = new Date('2026-05-24T12:00:00.000Z');
/** A well-formed commit id that no test repository holds. */
const ABSENT_COMMIT = '0123456789abcdef0123456789abcdef01234567';

afterEach(async () => {
	await removeTempTree(rootDir);
});

describe('an audit report whose baseline commit is missing', () => {
	test('reads stale with baseline_missing in a working repository, however young', async () => {
		const projectDir = await gitProject('rewritten', true);
		await writeReport(projectDir, ABSENT_COMMIT);

		const freshness = await evaluateAuditReportFreshness(projectDir, 'SECURITY', { now });

		expect(freshness.status).toBe('stale');
		expect(freshness.staleReasons).toEqual(['baseline_missing']);
		expect(freshness.ageDays).toBe(0);
		expect(freshness.gitInspected).toBe(false);
		expect(freshness.changes).toBeNull();
	});

	test('is stale on the panel read too, never fresh', async () => {
		const projectDir = await gitProject('panel', true);
		await writeReport(projectDir, ABSENT_COMMIT);

		const freshness = await auditReportFreshness(
			projectDir,
			'SECURITY',
			createAuditFreshnessContext(),
		);

		expect(freshness.status).toBe('stale');
		expect(freshness.staleReasons).toContain('baseline_missing');
	});

	test('keeps the age-only fallback when HEAD does not resolve', async () => {
		// A repository with no commits: git itself cannot answer, which is an inspection failure,
		// not a missing baseline (audit-report-code-change-staleness clause 4).
		const projectDir = await gitProject('no-commits', false);
		await writeReport(projectDir, ABSENT_COMMIT);

		const freshness = await evaluateAuditReportFreshness(projectDir, 'SECURITY', { now });

		expect(freshness.status).toBe('fresh');
		expect(freshness.staleReasons).not.toContain('baseline_missing');
		expect(freshness.gitInspected).toBe(false);
	});

	test('does not touch a report whose baseline resolves', async () => {
		const projectDir = await gitProject('resolves', true);
		const head = (await git(projectDir, ['rev-parse', 'HEAD'])).trim();
		await writeReport(projectDir, head);

		const freshness = await evaluateAuditReportFreshness(projectDir, 'SECURITY', { now });

		expect(freshness.status).toBe('fresh');
		expect(freshness.staleReasons).toEqual([]);
		expect(freshness.gitInspected).toBe(true);
	});
});

async function gitProject(name: string, withCommit: boolean): Promise<string> {
	const projectDir = join(rootDir, name);
	await mkdir(projectDir, { recursive: true });
	await git(projectDir, ['init']);
	await git(projectDir, ['config', 'user.email', 'aidd-test@example.invalid']);
	await git(projectDir, ['config', 'user.name', 'aidd Test']);
	if (withCommit) {
		await writeFile(join(projectDir, 'package.json'), '{"name":"test-project"}\n');
		await git(projectDir, ['add', 'package.json']);
		await git(projectDir, ['commit', '-m', 'chore: init']);
	}
	return projectDir;
}

async function writeReport(projectDir: string, gitHead: string): Promise<void> {
	const reportsDir = join(projectDir, '.aidd', 'audit-reports');
	await mkdir(reportsDir, { recursive: true });
	const body = prependAuditReportMetadata('# SECURITY\n', {
		generatedAt: now.toISOString(),
		gitHead,
		version: 1,
	});
	await writeFile(
		join(reportsDir, 'SECURITY-2026-05-24.md'),
		body.endsWith('\n') ? body : `${body}\n`,
	);
}

async function git(projectDir: string, args: string[]): Promise<string> {
	const proc = Bun.spawn(['git', '-C', projectDir, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if ((await proc.exited) !== 0) {
		throw new Error(`git ${args.join(' ')} failed: ${await new Response(proc.stderr).text()}`);
	}
	return await new Response(proc.stdout).text();
}
