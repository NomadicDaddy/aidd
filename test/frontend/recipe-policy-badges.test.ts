import { describe, expect, test } from 'bun:test';

import type { RecipeStepDefinition } from '../../frontend/src/api/types.ts';

import {
	applySkillExplainer,
	autoFixPolicyExplainer,
	continuePolicyExplainer,
	retriesExplainer,
	reviewSkillExplainer,
	stopPolicyExplainer,
} from '../../frontend/src/pages/recipes/recipe-badge-explainers.ts';
import { getRecipePolicyBadges } from '../../frontend/src/pages/recipes/recipe-policy.ts';

function step(id: string, partial: Partial<RecipeStepDefinition> = {}): RecipeStepDefinition {
	return { configJson: {}, id, name: id, stepType: 'shell', ...partial };
}

describe('recipe policy badges', () => {
	test('a recipe with no steps has no badges', () => {
		expect(getRecipePolicyBadges({ steps: [] })).toEqual([]);
	});

	test('steps with no failure policy read as stop, and stop alone carries no risk', () => {
		expect(getRecipePolicyBadges({ steps: [step('a'), step('b')] })).toEqual([
			{
				explainer: stopPolicyExplainer(2),
				key: 'stop',
				label: 'failure: stop (2)',
				risk: false,
			},
		]);
	});

	test('every policy and skill intent gets its badge, in a fixed order', () => {
		const badges = getRecipePolicyBadges({
			steps: [
				step('build', { onFailure: 'stop' }),
				step('lint', { onFailure: 'continue' }),
				step('fix', { onFailure: 'auto-fix' }),
				step('retry', { onFailure: 'stop', retryCount: 2 }),
				step('review', {
					configJson: { executionIntent: 'review-only', skillId: 'review' },
					stepType: 'skill',
				}),
				step('apply', {
					configJson: { executionIntent: 'apply-changes', skillId: 'apply' },
					stepType: 'skill',
				}),
			],
		});

		expect(badges.map((badge) => badge.key)).toEqual([
			'stop',
			'continue',
			'auto-fix',
			'retries',
			'review',
			'apply',
		]);
		expect(badges).toEqual([
			{
				explainer: stopPolicyExplainer(4),
				key: 'stop',
				label: 'failure: stop (4)',
				risk: false,
			},
			{
				explainer: continuePolicyExplainer(1),
				key: 'continue',
				label: 'failure: continue (1)',
				risk: true,
			},
			{
				explainer: autoFixPolicyExplainer(1),
				key: 'auto-fix',
				label: 'failure: auto-fix (1)',
				risk: true,
			},
			// The auto-fix step's implied retry adds to the explicit two.
			{ explainer: retriesExplainer(3), key: 'retries', label: 'retries: 3', risk: true },
			{
				explainer: reviewSkillExplainer(1),
				key: 'review',
				label: 'skills: review (1)',
				risk: false,
			},
			{
				explainer: applySkillExplainer(1),
				key: 'apply',
				label: 'skills: apply (1)',
				risk: false,
			},
		]);
	});

	test('only continue, auto-fix and retries reach the catalog card as risks', () => {
		const risky = getRecipePolicyBadges({
			steps: [
				step('lint', { onFailure: 'continue' }),
				step('fix', { onFailure: 'auto-fix' }),
			],
		})
			.filter((badge) => badge.risk)
			.map((badge) => badge.key);
		expect(risky).toEqual(['continue', 'auto-fix', 'retries']);
	});

	test('an explicit zero retry count on an auto-fix step suppresses the retries badge', () => {
		const keys = getRecipePolicyBadges({
			steps: [step('fix', { onFailure: 'auto-fix', retryCount: 0 })],
		}).map((badge) => badge.key);
		expect(keys).toEqual(['auto-fix']);
	});

	test('an execution intent on a non-skill step is not counted as a skill', () => {
		const keys = getRecipePolicyBadges({
			steps: [step('shell', { configJson: { executionIntent: 'apply-changes' } })],
		}).map((badge) => badge.key);
		expect(keys).toEqual(['stop']);
	});
});
