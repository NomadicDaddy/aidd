import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createAuditFreshnessContext } from 'aidd-shared/metadata/audit-freshness';
import { unavailableMarker } from 'aidd-shared/metadata/audit-freshness/unavailable';

import type { RawRunLedgerEntry } from '../../backend/src/services/projectMetadata/iterationParseHelpers.ts';

import { classifyAuditEntry } from '../../backend/src/services/maturity/artifactClassification.ts';
import { auditCompletionsFromLedger } from '../../backend/src/services/maturity/auditCompletions.ts';
import { gatherRunLedgerMetadata } from '../../backend/src/services/projectMetadata/iterationLogHelpers.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// maturity-audit-rows-from-own-run, criterion 1: a row reports its own audit's newest completed
// run, read from the ledger line that names the audit in auditFindings, never from what a run was
// launched to do.
describe('audit completions from the run ledger', () => {
	test('credits only the audits a line names, with each audit its own count', () => {
		const completions = auditCompletionsFromLedger([
			line('run_all', '2026-12-10T10:00:00.000Z', { SECURITY: 3, TESTING: 0 }),
			// A failed attempt records an empty map and says nothing about any audit.
			line('run_failed', '2026-12-12T10:00:00.000Z', {}),
			// A run with no audit findings at all, such as a coding run.
			{ endedAt: '2026-12-13T10:00:00.000Z', exitCode: 0, runId: 'run_code' },
		]);

		expect([...completions.keys()].sort()).toEqual(['SECURITY', 'TESTING']);
		expect(completions.get('SECURITY')).toEqual({
			findings: 3,
			finishedAt: '2026-12-10T10:00:00.000Z',
			runId: 'run_all',
		});
		// Zero findings is a completion, not an absence.
		expect(completions.get('TESTING')?.findings).toBe(0);
	});

	test('keeps the newest completion per audit, whatever order the lines are in', () => {
		const completions = auditCompletionsFromLedger([
			line('run_new', '2026-12-15T10:00:00.000Z', { SECURITY: 1 }),
			line('run_old', '2026-12-01T10:00:00.000Z', { SECURITY: 9 }),
		]);

		expect(completions.get('SECURITY')).toMatchObject({ findings: 1, runId: 'run_new' });
	});

	test('skips counts that are not finite numbers', () => {
		const completions = auditCompletionsFromLedger([
			line('run_bad', '2026-12-15T10:00:00.000Z', { SECURITY: 'three', TESTING: null }),
			{ auditFindings: ['SECURITY'], endedAt: '2026-12-15T10:00:00.000Z', runId: 'run_list' },
		]);

		expect(completions.size).toBe(0);
	});

	test('the project ledger read carries each audit completion', async () => {
		const projectDir = await testTempDir('aidd-audit-completions-ledger-');
		try {
			const metadataDir = join(projectDir, '.aidd');
			await mkdir(metadataDir, { recursive: true });
			const lines = [
				line('run_a', '2026-12-10T10:00:00.000Z', { SECURITY: 2 }),
				line('run_b', '2026-12-11T10:00:00.000Z', {}),
			];
			await writeFile(
				join(metadataDir, 'runs.jsonl'),
				`${lines.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
			);

			const ledger = await gatherRunLedgerMetadata(metadataDir);

			expect([...ledger.auditCompletions.keys()]).toEqual(['SECURITY']);
			expect(ledger.auditCompletions.get('SECURITY')?.runId).toBe('run_a');
		} finally {
			await removeTempTree(projectDir);
		}
	});
});

describe('audit row completion and report dates', () => {
	test('a row with no recorded completion still carries its newest report file, even an unavailable one', async () => {
		const projectDir = await testTempDir('aidd-audit-completions-rows-');
		try {
			const reportDir = join(projectDir, '.aidd', 'audit-reports');
			await mkdir(reportDir, { recursive: true });
			await writeFile(
				join(reportDir, 'SECURITY-2026-12-01.md'),
				`${unavailableMarker}\n# SECURITY could not run\n`,
			);
			const context = createAuditFreshnessContext();
			const completion = {
				findings: 4,
				finishedAt: '2026-12-02T10:00:00.000Z',
				runId: 'run_testing',
			};

			const [security, testing, hygiene] = await Promise.all([
				classifyAuditEntry('SECURITY', projectDir, new Set(), undefined, context),
				classifyAuditEntry('TESTING', projectDir, new Set(), completion, context),
				classifyAuditEntry('HYGIENE', projectDir, new Set(), undefined, context),
			]);

			// The unavailable report is no evidence, so freshness has no report date, but the
			// row can still say a report exists: "no recorded completion", not "never run".
			expect(security.entry.lastCompletion).toBeNull();
			expect(security.entry.lastReportAt).toBeNull();
			expect(security.entry.latestReportFileAt).not.toBeNull();
			expect(testing.entry.lastCompletion).toEqual(completion);
			expect(hygiene.entry.lastCompletion).toBeNull();
			expect(hygiene.entry.latestReportFileAt).toBeNull();
			// Freshness and the newest-report date share one stat pass per audit.
			expect(context.stampedReports?.size).toBe(3);
		} finally {
			await removeTempTree(projectDir);
		}
	});
});

function line(runId: string, endedAt: string, auditFindings: unknown): RawRunLedgerEntry {
	return { auditFindings, endedAt, exitCode: 0, runId, startedAt: endedAt };
}
