import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { normalizeRecipe } from '../../backend/src/services/recipeNormalize.ts';

const recipesDir = join(import.meta.dir, '..', '..', 'recipes');

interface RecipeFile {
	name: string;
	parameters: { defaultValue?: string; description: string; name: string }[];
	steps: { configJson: Record<string, unknown>; id?: string; name: string; stepType: string }[];
}

async function readRecipes(): Promise<Map<string, RecipeFile>> {
	const recipes = new Map<string, RecipeFile>();
	for (const file of (await readdir(recipesDir)).filter((entry) => entry.endsWith('.json'))) {
		const raw = await readFile(join(recipesDir, file), 'utf8');
		recipes.set(basename(file, '.json'), JSON.parse(raw) as RecipeFile);
	}
	return recipes;
}

describe('bundled recipe consistency', () => {
	test('uses normalized positional step ids without persisting redundant id fields', async () => {
		const recipes = await readRecipes();
		for (const [id, recipe] of recipes) {
			for (const [index, step] of recipe.steps.entries()) {
				expect(step.id, `${id} step ${index + 1} persists a redundant id`).toBeUndefined();
			}
			const normalized = normalizeRecipe(recipe, id);
			expect(normalized.steps.map((step) => step.id)).toEqual(
				recipe.steps.map((_, index) => `${id}_step_${index + 1}`),
			);
		}
	});

	test('names the review workflows accurately and keeps remediation category-complete', async () => {
		const recipes = await readRecipes();
		expect(recipes.get('coding-review-remediate-document-changes')?.name).toBe(
			'coding, deep review, remediation, and change documentation',
		);
		expect(recipes.get('coding-spirit-coderabbit-document-changes')?.name).toBe(
			'coding, spirit and CodeRabbit reviews, remediation, and change documentation',
		);

		for (const id of [
			'coding',
			'coding-review-remediate-document-changes',
			'coding-spirit-coderabbit-document-changes',
		]) {
			const remediationSteps =
				recipes.get(id)?.steps.filter((step) => step.name.startsWith('Remediate ')) ?? [];
			expect(remediationSteps.length, `${id} remediation steps`).toBeGreaterThan(0);
			for (const step of remediationSteps) {
				const prompt = String(step.configJson.prompt ?? '');
				expect(prompt).toContain('every confirmed finding that is reasonable, applicable');
				expect(prompt).toContain('do not restrict remediation to a fixed category list');
				expect(prompt).toContain('Do not act on false positives');
				expect(prompt).toContain('requires user input');
			}
		}
	});

	// `coding-spirit-document-changes` was retired once it drifted into a byte-identical copy of the
	// system `coding` recipe: two catalog entries that launch the same pipeline, one of which the
	// director never suggests. Distinct names and descriptions hid it, so key off behavior instead.
	test('no two recipes launch an identical pipeline', async () => {
		const recipes = await readRecipes();
		const byBehavior = new Map<string, string>();
		for (const [id, recipe] of recipes) {
			const behavior = JSON.stringify({
				parameters: recipe.parameters,
				steps: recipe.steps,
			});
			const twin = byBehavior.get(behavior);
			expect(
				twin,
				`${id} has the same parameters and steps as ${twin} — retire one or make them differ`,
			).toBeUndefined();
			byBehavior.set(behavior, id);
		}
	});

	// Audit mode runs one audit per session, and each session is one iteration, so an audit step's
	// own maxIterations overrides the operator's limit and stops the run with audits still pending.
	// "audit (all)" carried a 3 from aidd 3.0.0 and stopped repose after two of 26 audits
	// (remediation-20261121-audit-all-recipe-caps-three-audits, Phillip #62087).
	test('no audit step caps its iterations below the audits it runs', async () => {
		const recipes = await readRecipes();
		for (const [id, recipe] of recipes) {
			for (const [index, step] of recipe.steps.entries()) {
				const config = step.configJson;
				const where = `${id} step ${index + 1}`;
				// auditNames is read as the pipeline reads it (helpers.ts configStringList): a
				// comma-separated string or an array of names (Morticia N-1, #62163).
				const named = config.auditNames;
				const audits =
					typeof named === 'string'
						? named.split(',').filter((name) => name.trim() !== '').length
						: Array.isArray(named)
							? named.filter((name) => typeof name === 'string').length
							: 0;
				if (config.auditAll === true)
					expect(config.maxIterations, `${where} runs every audit`).toBeUndefined();
				else if (audits > 0 && config.maxIterations !== undefined)
					expect(config.maxIterations, `${where} audits`).toBeGreaterThanOrEqual(audits);
			}
		}
	});

	test('forwards the optional feature target through every coding workflow', async () => {
		const recipes = await readRecipes();
		for (const id of [
			'coding',
			'coding-review-remediate-document-changes',
			'coding-spirit-coderabbit-document-changes',
		]) {
			const recipe = recipes.get(id);
			const feature = recipe?.parameters.find((parameter) => parameter.name === 'feature');
			expect(feature?.defaultValue, `${id} feature default`).toBe('');
			expect(feature?.description, `${id} feature description`).toBe(
				'Optional feature directory or id to complete',
			);
			expect(recipe?.steps[0]?.configJson.feature, `${id} coding feature target`).toBe(
				'{feature}',
			);
		}
	});
});
