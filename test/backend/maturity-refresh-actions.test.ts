import { describe, expect, test } from 'bun:test';

import type {
	MaturityArtifactDto,
	MaturityAuditEntryDto,
	MaturityStageDto,
	MaturityStageId,
} from '../../backend/src/types.ts';

import {
	buildNextAction,
	buildRefreshActions,
} from '../../backend/src/services/maturity/maturityActions.ts';

// maturity-audit-rows-from-own-run, criterion 2: a stale item counts toward its stage's coverage,
// so once every stage is complete there is no next action, but the refresh work stays listed.
describe('maturity refresh actions', () => {
	test('stale items stay listed at full coverage, apart from the first missing item', () => {
		const audits = [
			auditEntry('SECURITY', 'stale'),
			auditEntry('TESTING', 'fresh'),
			auditEntry('HYGIENE', 'stale', true),
		];
		const stages = [
			stage('specified', [artifact('project.md', 'stale'), artifact('spec.md', 'fresh')]),
			stage(
				'audited',
				audits.map((entry) => artifact(`audit:${entry.auditName}`, 'stale')),
			),
		];

		const actions = buildRefreshActions(stages, audits);

		// One per stale required artifact and stale unskipped audit, in stage order.
		expect(actions.map((action) => [action.stageId, action.slug])).toEqual([
			['specified', 'project.md'],
			['audited', 'audit:SECURITY'],
		]);
		expect(actions[1]).toMatchObject({ auditName: 'SECURITY', invocation: 'audit' });
	});

	test('missing and optional items are not refresh work', () => {
		const stages = [
			stage('specified', [
				artifact('project.md', 'missing'),
				{ ...artifact('spec.md', 'stale'), required: false },
			]),
		];

		expect(buildRefreshActions(stages, [])).toEqual([]);
	});

	test('the next action still offers the first missing item before a stale one', () => {
		const current = stage('specified', [
			artifact('project.md', 'stale'),
			artifact('feature.json', 'missing'),
		]);

		expect(buildNextAction(current, [])).toMatchObject({
			invocation: 'feature',
			slug: 'feature.json',
			stageId: 'specified',
		});
		expect(buildRefreshActions([current], []).map((action) => action.slug)).toEqual([
			'project.md',
		]);
	});
});

function auditEntry(
	auditName: string,
	freshness: MaturityAuditEntryDto['freshness'],
	skipped = false,
): MaturityAuditEntryDto {
	return {
		ageDays: null,
		auditName,
		changes: null,
		deferred: false,
		freshness,
		lastCompletion: null,
		lastReportAt: null,
		latestReportFileAt: null,
		skipped,
		staleReasons: [],
	};
}

function artifact(slug: string, status: MaturityArtifactDto['status']): MaturityArtifactDto {
	return { kind: 'fs-file', label: slug, mtime: null, required: true, slug, status };
}

function stage(id: MaturityStageId, artifacts: MaturityArtifactDto[]): MaturityStageDto {
	return {
		artifacts,
		complete: artifacts.length,
		deferred: 0,
		description: id,
		id,
		label: id,
		notApplicable: 0,
		order: 0,
		required: artifacts.length,
		status: 'complete',
	};
}
