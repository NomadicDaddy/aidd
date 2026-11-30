import type { ProjectAssuranceProfile } from 'aidd-shared';

import { describe, expect, test } from 'bun:test';

import type { MaturityStageId, MaturityState } from '../../backend/src/types/maturity.ts';
import type { ProjectSummaryDto } from '../../backend/src/types/project.ts';

import {
	maturityDefersAudits,
	maturityEvidence,
} from '../../backend/src/services/director/priority/auditPolicy.ts';
import { buildProjectWork } from '../../backend/src/services/director/priority/workBuilder.ts';

// maturity-complete-and-unknown-states: a complete ladder and an uncomputed score both have no
// current stage, so the Director decides by `state`. Full hardening keeps a High finding High
// unless maturity defers it, which isolates the deferral under test.
const fullHardening: ProjectAssuranceProfile = {
	authMode: 'tenant_rbac',
	bucket: 'public_multi_tenant',
	criticality: 'business_critical',
	dataSensitivity: 'regulated',
	deployment: 'cloud',
	derivesFromTemplate: 'none',
	externalIntegrations: 'financial_or_security',
	hasCliBinary: 'none',
	publishesReleaseArchives: 'none',
	shipsContainerImage: 'published',
	source: 'explicit',
	updatedAt: '2026-01-01T00:00:00.000Z',
};

function project(state: MaturityState, stage: MaturityStageId | null): ProjectSummaryDto {
	const summary = { fresh: 0, missing: 0, present: 0, requiredMissing: 0, stale: 0, total: 0 };
	return {
		artifactHealth: 'fresh',
		featureStats: { closed: 0, failing: 0, open: 0, passing: 0, total: 1, waitingApproval: 0 },
		metadata: {
			artifactCheck: {
				artifacts: [],
				checkedAt: '2026-01-01T00:00:00.000Z',
				staleThresholdDays: 30,
				summary,
			},
			maturity: {
				currentStageId: stage,
				currentStageLabel: stage,
				nextArtifactLabel: null,
				nextArtifactSlug: null,
				percent: state === 'complete' ? 100 : 0,
				stageStatuses: [],
				state,
			},
			profile: fullHardening,
		},
		name: 'p',
		phase: 'coding',
	} as unknown as ProjectSummaryDto;
}

function highAuditItem(p: ProjectSummaryDto) {
	const backlog = {
		audit: { blockedCount: 0, bySeverity: { high: 1 }, count: 1, readyCount: 1, top: [] },
		feature: { blockedCount: 0, count: 0, readyCount: 0, top: [] },
		remediation: { blockedCount: 0, count: 0, readyCount: 0, top: [] },
		roadmapBlock: null,
		unfolded: { count: 0, top: [] },
	};
	const health = {
		checkedAt: '2026-01-01T00:00:00.000Z',
		fresh: [],
		missing: [],
		stale: [],
		staleThresholdDays: 30,
	};
	return buildProjectWork(p, backlog, health, true).find(
		(item) => item.taskType === 'audit_backlog',
	);
}

describe('Director maturity states', () => {
	test('a complete ladder never defers audits, and its High finding stays High', () => {
		const complete = project('complete', null);
		expect(maturityDefersAudits(complete)).toBe(false);
		const item = highAuditItem(complete);
		expect(item?.riskLevel).toBe('HIGH');
		expect(item?.evidence).toMatchObject({
			maturityDeferred: false,
			maturityStage: null,
			maturityState: 'complete',
		});
	});

	test('an uncomputed score defers audits, capping a High finding at Medium', () => {
		const unavailable = project('unavailable', null);
		expect(maturityDefersAudits(unavailable)).toBe(true);
		expect(highAuditItem(unavailable)?.riskLevel).toBe('MEDIUM');
		expect(maturityEvidence(unavailable)).toEqual({
			maturityDeferred: true,
			maturityStage: null,
			maturityState: 'unavailable',
		});
	});

	test('a first gap defers only while it sits below the engaged stage', () => {
		expect(maturityDefersAudits(project('gap', 'specified'))).toBe(true);
		expect(highAuditItem(project('gap', 'specified'))?.riskLevel).toBe('MEDIUM');
		expect(maturityDefersAudits(project('gap', 'engaged'))).toBe(false);
		expect(highAuditItem(project('gap', 'audited'))?.riskLevel).toBe('HIGH');
	});
});
