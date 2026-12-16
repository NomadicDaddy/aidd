import { listSkillDefinitions, type SkillDefinition } from 'aidd-shared/skills/catalog';
import { isSystemRecipeId } from 'aidd-shared/system-recipes';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';

import type { CatalogItem, ReferenceSource } from './classify.ts';

import { FEATURE_COVERAGE_AUDIT_RECIPE } from '../../../backend/src/services/director/recipeLaunchPolicy.ts';
import { skillContractDeps } from '../../../cli/src/metadata/scaffoldSkillContracts.ts';
import { MATURITY_SKILL_IDS, RECIPE_SKILL_IDS } from '../../../frontend/src/lib/catalogCuration.ts';
import { GUIDELINE_LIBRARY } from './classify.ts';

// Reads every reference to a bundled recipe or skill from the sources themselves, never from
// names. The Director's work recipes are the `suggestedRecipe` literals in its priority builders
// plus the coverage recipe, so a test pins each one to a bundled recipe.

/** Folders whose source names the recipes the Director suggests. */
const DIRECTOR_SOURCE_DIRS = ['backend/src/services/director/priority'];

/** Doc folders searched for a backticked mention. The catalog page lists every recipe, so it says nothing about use. */
const DOC_DIRS = ['docs', 'frontend/content/docs'];
const DOC_EXCLUDES = new Set(['docs/CHANGELOG.md', 'docs/reference/recipes.md']);

interface RecipeStep {
	configJson?: { recipeName?: unknown; skillId?: unknown };
	stepType?: unknown;
}

interface RecipeFile {
	name?: unknown;
	steps?: RecipeStep[];
}

export interface CatalogReferences {
	items: CatalogItem[];
	/** Keyed `kind:id`. */
	sources: Map<string, ReferenceSource[]>;
	warnings: string[];
}

/**
 * The map key for one item.
 * @param kind The item kind.
 * @param id The item id.
 * @returns The key.
 */
export function itemKey(kind: CatalogItem['kind'], id: string): string {
	return `${kind}:${id}`;
}

async function listFiles(dir: string, suffix: string): Promise<string[]> {
	const entries = await readdir(dir, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
		.map((entry) => join(entry.parentPath, entry.name));
}

/**
 * The recipes the Director suggests, read from its priority builders' source.
 * @param root The aidd checkout.
 * @returns Recipe ids, sorted.
 */
export async function directorRecipeIds(root: string): Promise<string[]> {
	const ids = new Set<string>([FEATURE_COVERAGE_AUDIT_RECIPE]);
	for (const dir of DIRECTOR_SOURCE_DIRS) {
		for (const file of await listFiles(join(root, dir), '.ts')) {
			const text = await readFile(file, 'utf8');
			for (const match of text.matchAll(/suggestedRecipe:\s*'([a-z0-9-]+)'/g)) {
				if (match[1]) ids.add(match[1]);
			}
		}
	}
	return [...ids].sort();
}

async function readRecipes(root: string): Promise<Map<string, RecipeFile>> {
	const recipes = new Map<string, RecipeFile>();
	for (const file of (await readdir(join(root, 'recipes'))).filter((f) => f.endsWith('.json'))) {
		const parsed = JSON.parse(
			await readFile(join(root, 'recipes', file), 'utf8'),
		) as RecipeFile;
		recipes.set(basename(file, '.json'), parsed);
	}
	return recipes;
}

async function docMentions(root: string, ids: readonly string[]): Promise<Map<string, string[]>> {
	const mentions = new Map<string, string[]>();
	for (const dir of DOC_DIRS) {
		for (const file of await listFiles(join(root, dir), '.md')) {
			const path = relative(root, file).replace(/\\/g, '/');
			if (DOC_EXCLUDES.has(path)) continue;
			const text = await readFile(file, 'utf8');
			for (const id of ids) {
				if (text.includes(`\`${id}\``))
					mentions.set(id, [...(mentions.get(id) ?? []), path]);
			}
		}
	}
	return mentions;
}

class SourceIndex {
	readonly sources = new Map<string, ReferenceSource[]>();

	add(kind: CatalogItem['kind'], id: string, source: ReferenceSource): void {
		const key = itemKey(kind, id);
		const list = this.sources.get(key) ?? [];
		const known = list.some((s) => s.kind === source.kind && s.name === source.name);
		if (!known) list.push(source);
		this.sources.set(key, list);
	}
}

/** A `{parameter}` placeholder resolved at launch, which names no fixed catalog item. */
function isLiteral(value: unknown): value is string {
	return typeof value === 'string' && !value.includes('{') && !value.includes('}');
}

function recipeRefTarget(step: RecipeStep, idByName: Map<string, string>): string | undefined {
	const name = step.configJson?.recipeName;
	return step.stepType === 'recipe-ref' && isLiteral(name) ? idByName.get(name) : undefined;
}

function stepSkillId(step: RecipeStep): string | undefined {
	const id = step.configJson?.skillId;
	return step.stepType === 'skill' && isLiteral(id) ? id : undefined;
}

/** Index recipe steps, recipe-refs and system recipes; return the skills recipe steps use. */
function indexRecipes(index: SourceIndex, recipes: Map<string, RecipeFile>): Set<string> {
	// A recipe-ref names its target by display name or by id.
	const idByName = new Map<string, string>();
	for (const [id, recipe] of recipes) {
		idByName.set(id, id);
		if (typeof recipe.name === 'string') idByName.set(recipe.name, id);
	}
	const stepSkills = new Set<string>();
	for (const [recipeId, recipe] of recipes) {
		for (const step of recipe.steps ?? []) {
			const skillId = stepSkillId(step);
			if (skillId) {
				stepSkills.add(skillId);
				index.add('skill', skillId, { kind: 'recipe', name: recipeId });
			}
			const target = recipeRefTarget(step, idByName);
			if (target) index.add('recipe', target, { kind: 'recipe', name: recipeId });
		}
		if (isSystemRecipeId(recipeId)) {
			index.add('recipe', recipeId, { kind: 'system', name: 'system recipe' });
		}
	}
	return stepSkills;
}

function indexSkillLists(index: SourceIndex, skills: readonly SkillDefinition[]): void {
	for (const id of MATURITY_SKILL_IDS)
		index.add('skill', id, { kind: 'maturity', name: 'maturity' });
	for (const id of GUIDELINE_LIBRARY) {
		index.add('skill', id, { kind: 'guideline', name: 'guideline library' });
	}
	for (const skill of skills) {
		for (const id of skillContractDeps(skill)?.contracts ?? []) {
			if (id !== skill.id) index.add('skill', id, { kind: 'contract', name: skill.id });
		}
	}
}

function badgeWarnings(stepSkills: ReadonlySet<string>): string[] {
	const badgeOnly = [...RECIPE_SKILL_IDS].filter((id) => !stepSkills.has(id));
	const stepOnly = [...stepSkills].filter((id) => !RECIPE_SKILL_IDS.has(id));
	return [
		...badgeOnly.map((id) => `\`${id}\` is in RECIPE_SKILL_IDS, but no recipe step uses it.`),
		...stepOnly.map((id) => `\`${id}\` is a recipe step, but RECIPE_SKILL_IDS omits it.`),
	];
}

/**
 * Read every bundled recipe and skill and every reference to each.
 * @param root The aidd checkout.
 * @returns The items, their references, and any warnings.
 */
export async function collectReferences(root: string): Promise<CatalogReferences> {
	const index = new SourceIndex();
	const recipes = await readRecipes(root);
	const skills = await listSkillDefinitions(root);
	const stepSkills = indexRecipes(index, recipes);
	for (const id of await directorRecipeIds(root)) {
		index.add('recipe', id, { kind: 'director', name: 'Director' });
	}
	indexSkillLists(index, skills);
	const items: CatalogItem[] = [
		...[...recipes.keys()].sort().map((id) => ({ id, kind: 'recipe' as const })),
		...skills.map((skill) => ({
			category: skill.category,
			id: skill.id,
			kind: 'skill' as const,
		})),
	];
	const mentions = await docMentions(
		root,
		items.map((item) => item.id),
	);
	for (const item of items) {
		for (const path of mentions.get(item.id) ?? []) {
			index.add(item.kind, item.id, { kind: 'docs', name: path });
		}
	}
	return { items, sources: index.sources, warnings: badgeWarnings(stepSkills) };
}
