import {
	type AuditFreshnessContext,
	type AuditReportFreshness,
	createAuditFreshnessContext,
} from 'aidd-shared/metadata/audit-freshness';
import { discoverProjectAuditNames } from 'aidd-shared/modes/audit-shared';

import type { ProjectArtifactCheckSummary } from '../../../types.ts';
import type { DirectorAuditHealth } from './types.ts';

import { auditReportFreshness } from '../../audit/auditReportFreshness.ts';

interface AuditReport {
	freshness: AuditReportFreshness;
	name: string;
}

export async function checkAuditHealth(
	catalogDir: string,
	projectDir: string,
	artifactCheck: null | ProjectArtifactCheckSummary,
	options: { auditFreshnessContext?: AuditFreshnessContext } = {},
): Promise<DirectorAuditHealth> {
	const staleThresholdDays = artifactCheck?.staleThresholdDays ?? 30;
	const auditNames = await discoverProjectAuditNames(projectDir, {
		applyProfile: true,
		catalogDir,
	});
	const now = Date.now();
	const context = options.auditFreshnessContext ?? createAuditFreshnessContext();
	const reports: AuditReport[] = [];
	for (const name of auditNames) {
		reports.push({ freshness: await auditReportFreshness(projectDir, name, context), name });
	}
	// An audit that does not apply to the project is on none of the three lists.
	const withStatus = (status: AuditReportFreshness['status']): AuditReport[] =>
		reports.filter(({ freshness }) => freshness.status === status);
	return {
		checkedAt: new Date(now).toISOString(),
		fresh: withStatus('fresh').map(({ name }) => name),
		missing: withStatus('missing').map(({ name }) => name),
		stale: withStatus('stale').map(({ freshness, name }) => ({
			ageDays: freshness.ageDays,
			changes: freshness.changes,
			name,
			reasons: freshness.staleReasons,
			report: freshness.report ?? name,
		})),
		staleThresholdDays,
	};
}
