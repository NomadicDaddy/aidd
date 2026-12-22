import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import type { DirectorOutput, DirectorSuggestion } from 'aidd-shared';

import { resolveMergedConfig } from 'aidd-shared/config';

import type { FleetSummary } from '../../backend/src/services/director/types.ts';

import { directorCycles, suggestions } from '../../backend/src/db/schema.ts';
import { persistCycleResult } from '../../backend/src/services/director/cyclePersistence.ts';
import {
	dropFreshCoverageSuggestions,
	FEATURE_COVERAGE_STALE_DAYS,
	featureCoverageAuditAgeDays,
} from '../../backend/src/services/director/fleetSummaryService.ts';
import { intrinsicRefusal } from '../../backend/src/services/director/suggestionAutoLaunchBounds.ts';
import {
	resolveParameters,
	substituteConfig,
} from '../../backend/src/services/pipeline/helpers.ts';
import {
	cadenceHarness,
	loadRecipe,
	seedSuggestion,
	writeCoverageReport,
} from './_helpers/coverage-cadence-harness.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// coverage-cadence (.aidd/features/coverage-cadence): the Director recommends a feature coverage
// audit when a project's newest report is missing or 30 days old, and never launches it itself.

const NOW = Date.UTC(2026, 11, 16, 12);
const AUDIT = 'feature-coverage-audit';

function coverageSuggestion(projectId: string, recipe = AUDIT): DirectorSuggestion {
	return {
		description: 'desc',
		evidence: {},
		projectId,
		reasoning: 'because',
		riskLevel: 'LOW',
		suggestedRecipe: recipe,
		taskType: 'artifact_maintenance',
		title: `${recipe} for ${projectId}`,
	};
}

function ages(entries: Record<string, null | number>) {
	return Object.entries(entries).map(([slug, featureCoverageAuditAgeDays]) => ({
		featureCoverageAuditAgeDays,
		slug,
	}));
}

describe('the coverage report age', () => {
	test('is null with no reports folder, and with only names that are not a dated report', async () => {
		const h = await cadenceHarness();
		try {
			expect(await featureCoverageAuditAgeDays(h.projectDir, NOW)).toBeNull();
			await writeCoverageReport(h.projectDir, `${AUDIT}-2026-12-12-old.md`, 1, NOW);
			await writeCoverageReport(h.projectDir, `${AUDIT}.md`, 1, NOW);
			await writeCoverageReport(h.projectDir, 'feature-review-2026-12-12.md', 1, NOW);
			expect(await featureCoverageAuditAgeDays(h.projectDir, NOW)).toBeNull();
		} finally {
			await h.cleanup();
		}
	});

	test('is the whole days since the newest dated report, stale or fresh', async () => {
		const h = await cadenceHarness();
		try {
			await writeCoverageReport(h.projectDir, `${AUDIT}-2026-11-01.md`, 45, NOW);
			expect(await featureCoverageAuditAgeDays(h.projectDir, NOW)).toBe(45);
			await writeCoverageReport(h.projectDir, `${AUDIT}-2026-12-16.md`, 0, NOW);
			expect(await featureCoverageAuditAgeDays(h.projectDir, NOW)).toBe(0);
		} finally {
			await h.cleanup();
		}
	});

	test('reaches the fleet summary as featureCoverageAuditAgeDays', async () => {
		const h = await cadenceHarness();
		try {
			const before = await h.service.getFleetSummary();
			expect(before.projects.map((row) => row.featureCoverageAuditAgeDays)).toEqual([null]);
			await writeCoverageReport(h.projectDir, `${AUDIT}-2026-11-10.md`, 36, Date.now());
			const after = await h.service.getFleetSummary();
			expect(
				after.projects.map((row) => [row.slug, row.featureCoverageAuditAgeDays]),
			).toEqual([['sample-project', 36]]);
		} finally {
			await h.cleanup();
		}
	});
});

describe('a fresh report vetoes the suggestion', () => {
	test('the threshold is 30 days', () => {
		expect(FEATURE_COVERAGE_STALE_DAYS).toBe(30);
	});

	test('29 days drops it and 30 keeps it; no report keeps it', () => {
		const kept = dropFreshCoverageSuggestions(
			[coverageSuggestion('at-29'), coverageSuggestion('at-30'), coverageSuggestion('none')],
			ages({ 'at-29': 29, 'at-30': 30, none: null }),
		);
		expect(kept.map((suggestion) => suggestion.projectId)).toEqual(['at-30', 'none']);
	});

	test('other recipes, and projects the summary does not carry, are untouched', () => {
		const input = [coverageSuggestion('fresh', 'coding'), coverageSuggestion('unknown')];
		expect(dropFreshCoverageSuggestions(input, ages({ fresh: 0 }))).toEqual(input);
	});

	test('a cycle whose summary carries a fresh age stores no coverage suggestion', async () => {
		const h = await cadenceHarness();
		try {
			await h.db
				.insert(directorCycles)
				.values({ id: 'c1', startedAt: NOW, status: 'running' });
			const output: DirectorOutput = {
				fleetSummary: {
					byRisk: { HIGH: 0, LOW: 3, MEDIUM: 0 },
					byType: { artifact_maintenance: 3 },
					crossProjectPatterns: [],
					totalSuggestions: 3,
				},
				suggestions: [
					coverageSuggestion('fresh-app'),
					coverageSuggestion('stale-app'),
					coverageSuggestion('fresh-app', 'coding'),
				],
			};
			const summary = {
				fleetAggregations: { fleetHealthScore: 80 },
				projects: ages({ 'fresh-app': 3, 'stale-app': 31 }),
			} as unknown as FleetSummary;
			const deps = { ...h, getConfig: () => h.config };
			await persistCycleResult(deps, 'c1', summary, output, 0, 'ok');
			const stored = await h.db
				.select()
				.from(suggestions)
				.where(eq(suggestions.cycleId, 'c1'));
			expect(stored.map((row) => row.title).sort()).toEqual([
				'coding for fresh-app',
				`${AUDIT} for stale-app`,
			]);
		} finally {
			await h.cleanup();
		}
	});
});

describe('the Director never launches it', () => {
	function autoLaunch(allowedRecipes?: string[]) {
		const director = { suggestions: { autoLaunch: { allowedRecipes, enabled: true } } };
		const resolved = resolveMergedConfig({ director }).director?.suggestions.autoLaunch;
		if (!resolved) throw new Error('auto-launch config did not resolve');
		return resolved;
	}
	const candidate = (recipe: string) => ({
		id: 'sug_1',
		projectId: 'sample-project',
		rank: 1,
		riskLevel: 'LOW',
		suggestedRecipe: recipe,
		title: 'Run it',
	});

	test('cycle auto-launch refuses it with the default allow-list and when the list names it', () => {
		const byDefault = autoLaunch();
		expect(byDefault.allowedRecipes).not.toContain(AUDIT);
		const listed = autoLaunch([AUDIT, 'coding']);
		expect(listed.allowedRecipes).toContain(AUDIT);
		for (const config of [byDefault, listed]) {
			const refusal = intrinsicRefusal(candidate(AUDIT), config);
			expect(refusal?.code).toBe('recipe_backed');
			expect(refusal?.reason).toContain('changes feature records');
		}
		expect(intrinsicRefusal(candidate('coding'), listed)).toBeNull();
	});

	test('chat refuses it before the claim, and Launch then binds the project', async () => {
		const h = await cadenceHarness();
		try {
			await seedSuggestion(h.db, 'sug_cov', AUDIT);
			await expect(h.chatTools.launchSuggestion('sug_cov', TEST_LAUNCHER)).rejects.toThrow(
				/press Launch/,
			);
			const [held] = await h.db
				.select()
				.from(suggestions)
				.where(eq(suggestions.id, 'sug_cov'));
			expect(held?.status).toBe('pending');
			expect(h.launches).toEqual([]);

			const outcome = await h.service.launchSuggestion('sug_cov', TEST_LAUNCHER);
			expect(outcome.launch?.kind).toBe('pipeline');
			expect(h.launches.map((launch) => launch.recipeId)).toEqual([AUDIT]);
			const recipe = await loadRecipe(AUDIT);
			const parameters = resolveParameters({ ...h.launches[0]!, recipe });
			const step = substituteConfig(recipe.steps[0]!.configJson, parameters);
			expect(step).toEqual({
				args: 'sample-project --apply',
				executionIntent: 'apply-changes',
				skillId: AUDIT,
			});
		} finally {
			await h.cleanup();
		}
	});

	test('another recipe still launches from chat', async () => {
		const h = await cadenceHarness();
		try {
			await seedSuggestion(h.db, 'sug_other', 'codebase-analysis');
			const launched = await h.chatTools.launchSuggestion('sug_other', TEST_LAUNCHER);
			expect(launched.pipelineSessionId).toBe('pipe_1');
			expect(h.launches.map((launch) => launch.recipeId)).toEqual(['codebase-analysis']);
		} finally {
			await h.cleanup();
		}
	});
});
