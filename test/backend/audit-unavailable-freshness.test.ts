import { describe, expect, test } from 'bun:test';
import {
	createAuditFreshnessContext,
	evaluateAuditReportFreshness,
} from 'aidd-shared/metadata/audit-freshness';
import { notApplicableMarker } from 'aidd-shared/metadata/audit-freshness/not-applicable';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { simulationMarker, unavailableMarker } from 'aidd-shared/modes/audit-shared';

import { auditReportFreshness } from '../../backend/src/services/audit/auditReportFreshness.ts';
import { coverageOf } from '../../backend/src/services/maturity/maturityCoverage.ts';
import { classifyAuditEntry } from '../../backend/src/services/maturity/artifactClassification.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// A could-not-run report is on disk so its reason can be read, not as evidence. If a panel
// surface counted it, an audit nothing performed would show as fresh and never be run again.
describe('could-not-run reports on panel surfaces', () => {
	test('the maturity view and the shared panel read both treat the audit as unaudited', async () => {
		const projectDir = await testTempDir('aidd-panel-unavailable-');
		try {
			const store = new FileAiddStore(projectDir);
			await store.writeAuditReport(
				'LIGHTHOUSE',
				`${unavailableMarker}\n> **Audit could not run:** no artifact.\n\n# LIGHTHOUSE`,
			);
			const context = createAuditFreshnessContext();

			expect((await auditReportFreshness(projectDir, 'LIGHTHOUSE', context)).status).toBe(
				'missing',
			);
			const { artifact, entry } = await classifyAuditEntry(
				'LIGHTHOUSE',
				projectDir,
				undefined,
				undefined,
				context,
			);
			expect(entry.freshness).toBe('missing');
			expect(artifact.status).toBe('missing');
		} finally {
			await removeTempTree(projectDir);
		}
	});

	test('a real report still reads fresh, and the last real report shows through', async () => {
		const projectDir = await testTempDir('aidd-panel-unavailable-behind-');
		try {
			const store = new FileAiddStore(projectDir);
			const earlier = new Date(Date.now() - 2 * 86_400_000);
			await store.writeAuditReport('SECURITY', '# SECURITY real report', earlier);
			await store.writeAuditReport('SECURITY', `${unavailableMarker}\n# SECURITY`);

			const freshness = await auditReportFreshness(
				projectDir,
				'SECURITY',
				createAuditFreshnessContext(),
			);
			expect(freshness.status).toBe('fresh');
			expect(freshness.report).toBe(`SECURITY-${earlier.toISOString().slice(0, 10)}.md`);
		} finally {
			await removeTempTree(projectDir);
		}
	});

	// The marker says what a report is only on the leading lines the writer puts it on. A real
	// report that quotes it (an audit of aidd itself can) is evidence here as it is for the CLI.
	test('a real report that quotes the marker in its body still reads fresh', async () => {
		const projectDir = await testTempDir('aidd-panel-quoted-marker-');
		try {
			await new FileAiddStore(projectDir).writeAuditReport(
				'SECURITY',
				`# SECURITY\n\nThe writer prefixes a could-not-run report with:\n\n${unavailableMarker}\n`,
			);
			const context = createAuditFreshnessContext();

			expect((await auditReportFreshness(projectDir, 'SECURITY', context)).status).toBe(
				'fresh',
			);
			const { entry } = await classifyAuditEntry(
				'SECURITY',
				projectDir,
				undefined,
				undefined,
				context,
			);
			expect(entry.freshness).toBe('fresh');
		} finally {
			await removeTempTree(projectDir);
		}
	});

	// Reports written before the could-not-run marker existed carry no marker. One whose own
	// status line says the audit was skipped is still not evidence, for the panel and for the
	// CLI's audit selection alike.
	test('an unmarked report that declares itself skipped is not evidence', async () => {
		const projectDir = await testTempDir('aidd-panel-unmarked-skip-');
		const skipped = '# LIGHTHOUSE\n\n**Status:** SKIPPED / data-unavailable\n\nNo artifact.\n';
		try {
			const store = new FileAiddStore(projectDir);
			await store.writeAuditReport('LIGHTHOUSE', skipped);
			const context = createAuditFreshnessContext();
			expect((await auditReportFreshness(projectDir, 'LIGHTHOUSE', context)).status).toBe(
				'missing',
			);
			const selection = await evaluateAuditReportFreshness(projectDir, 'LIGHTHOUSE', {
				excludedReportMarkers: [simulationMarker, unavailableMarker],
			});
			expect(selection.status).toBe('missing');
			// A reader that does not pass over could-not-run reports is not asked to judge this
			// one either.
			const unfiltered = await evaluateAuditReportFreshness(projectDir, 'LIGHTHOUSE', {
				excludedReportMarkers: [simulationMarker],
			});
			expect(unfiltered.status).toBe('fresh');
		} finally {
			await removeTempTree(projectDir);
		}
	});

	test('the last real report shows through an unmarked skipped one', async () => {
		const projectDir = await testTempDir('aidd-panel-unmarked-skip-behind-');
		try {
			const store = new FileAiddStore(projectDir);
			const earlier = new Date(Date.now() - 2 * 86_400_000);
			await store.writeAuditReport(
				'LIGHTHOUSE',
				'# LIGHTHOUSE\n\n**Status:** MEASURED\n',
				earlier,
			);
			await store.writeAuditReport(
				'LIGHTHOUSE',
				'# LIGHTHOUSE\n\n> **Status:** `SKIPPED / data-unavailable`\n',
			);
			const freshness = await auditReportFreshness(
				projectDir,
				'LIGHTHOUSE',
				createAuditFreshnessContext(),
			);
			expect(freshness.status).toBe('fresh');
			expect(freshness.report).toBe(`LIGHTHOUSE-${earlier.toISOString().slice(0, 10)}.md`);
		} finally {
			await removeTempTree(projectDir);
		}
	});

	test('a measured report that names a skipped sub-metric still reads fresh', async () => {
		const projectDir = await testTempDir('aidd-panel-skipped-submetric-');
		try {
			await new FileAiddStore(projectDir).writeAuditReport(
				'LIGHTHOUSE',
				[
					'# LIGHTHOUSE',
					'',
					'**Status:** MEASURED',
					'**Mobile Status:** SKIPPED / data-unavailable',
					'| Field INP | SKIPPED / data-unavailable |',
					'The earlier run said **Status:** SKIPPED / data-unavailable; this one measured.',
					'',
				].join('\n'),
			);
			const freshness = await auditReportFreshness(
				projectDir,
				'LIGHTHOUSE',
				createAuditFreshnessContext(),
			);
			expect(freshness.status).toBe('fresh');
		} finally {
			await removeTempTree(projectDir);
		}
	});

	// Pinned, not endorsed: the panel has always counted a simulated report, unlike the CLI's
	// audit selection. This change leaves that as it was.
	test('a simulated report still counts on panel surfaces', async () => {
		const projectDir = await testTempDir('aidd-panel-simulated-');
		try {
			await new FileAiddStore(projectDir).writeAuditReport(
				'SECURITY',
				`${simulationMarker}\n# SECURITY`,
			);
			const freshness = await auditReportFreshness(
				projectDir,
				'SECURITY',
				createAuditFreshnessContext(),
			);
			expect(freshness.status).toBe('fresh');
		} finally {
			await removeTempTree(projectDir);
		}
	});
});

describe('not-applicable reports on panel surfaces', () => {
	test('the audit leaves the maturity count without being marked waived by the operator', async () => {
		const projectDir = await testTempDir('aidd-panel-not-applicable-');
		try {
			await new FileAiddStore(projectDir).writeAuditReport(
				'FEASIBILITY',
				`${notApplicableMarker('proposal')}\n> **Audit not applicable:** no proposal.\n`,
			);
			const { artifact, entry } = await classifyAuditEntry(
				'FEASIBILITY',
				projectDir,
				undefined,
				undefined,
				createAuditFreshnessContext(),
			);
			expect(entry.freshness).toBe('not_applicable');
			expect(entry.skipped).toBe(false);
			expect(coverageOf([artifact])).toMatchObject({
				applicable: 0,
				missing: 0,
				notApplicable: 1,
				stale: 0,
			});
		} finally {
			await removeTempTree(projectDir);
		}
	});
});
