import { describe, expect, test } from 'bun:test';
import { listSkillDefinitions } from 'aidd-shared/skills/catalog';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { fetchResources } from '../../skills/catalog-usage/scripts/catalog-usage.ts';
import {
	classifyItem,
	GUIDELINE_LIBRARY,
	isReferenced,
	isSpecialist,
	type ReferenceSource,
	serverWindow,
	usageByItem,
	windowCoverage,
} from '../../skills/catalog-usage/scripts/classify.ts';
import { renderReport } from '../../skills/catalog-usage/scripts/render.ts';
import {
	collectReferences,
	directorRecipeIds,
	itemKey,
} from '../../skills/catalog-usage/scripts/sources.ts';

const root = process.cwd();
const covered = windowCoverage(90, { coveredSince: 1_000, windowStart: 5_000 });
const uncovered = windowCoverage(90, { coveredSince: 9_000, windowStart: 5_000 });
const recipe = (name: string): ReferenceSource => ({ kind: 'recipe', name });
const docs: ReferenceSource = { kind: 'docs', name: 'docs/guide.md' };

describe('catalog-usage classification', () => {
	test('specialist is exactly one recipe or docs alone, independent of launches', () => {
		expect(isSpecialist([recipe('a')])).toBe(true);
		expect(isSpecialist([recipe('a'), docs])).toBe(true);
		expect(isSpecialist([docs])).toBe(true);
		expect(isSpecialist([recipe('a'), recipe('b')])).toBe(false);
		expect(isSpecialist([recipe('a'), { kind: 'maturity', name: 'maturity' }])).toBe(false);
		expect(isSpecialist([])).toBe(false);
		expect(isReferenced([docs])).toBe(false);
		const used = classifyItem(
			{ id: 's', kind: 'skill' },
			[recipe('a')],
			{ lastUsedAt: 4, launches: 3 },
			covered,
		);
		expect(used).toMatchObject({ disposition: 'keep', specialist: true });
	});

	test('a window is covered only when the server boundary is at or before its start', () => {
		expect(windowCoverage(90, { coveredSince: 5_000, windowStart: 5_000 }).complete).toBe(true);
		expect(covered.complete).toBe(true);
		expect(uncovered.complete).toBe(false);
		expect(windowCoverage(90, { coveredSince: null, windowStart: 5_000 }).complete).toBe(false);
		expect(windowCoverage(90, 'connect ECONNREFUSED').complete).toBe(false);
		// A panel that predates the coverage fields reports neither: coverage is unknown.
		const older = serverWindow({});
		expect(older).toEqual({ coveredSince: null, windowStart: null });
		expect(windowCoverage(90, older).complete).toBe(false);
		expect(serverWindow({ coveredSince: '5', windowStart: 9 })).toEqual({
			coveredSince: null,
			windowStart: 9,
		});
	});

	test('a zero in a covered window differs from missing history', () => {
		const idle = { id: 'idle', kind: 'skill' as const };
		expect(classifyItem(idle, [], undefined, covered)).toMatchObject({
			disposition: 'candidate-for-retirement',
			lastInvoked: null,
			launches: 0,
		});
		// An old surviving row, with the boundary moved past the window start by a later purge.
		const old = { lastUsedAt: 100, launches: 0 };
		expect(classifyItem(idle, [], old, uncovered)).toMatchObject({
			disposition: 'keep',
			lastInvoked: 100,
			launches: null,
		});
		expect(classifyItem(idle, [], { lastUsedAt: 6_000, launches: 2 }, uncovered)).toMatchObject(
			{
				disposition: 'keep',
				launches: null,
			},
		);
	});

	test('guideline-library skills are referenced at zero launches, and every one is bundled', async () => {
		const bundled = new Set((await listSkillDefinitions(root)).map((skill) => skill.id));
		for (const id of GUIDELINE_LIBRARY) expect(bundled.has(id)).toBe(true);
		const { sources } = await collectReferences(root);
		for (const id of GUIDELINE_LIBRARY) {
			const row = classifyItem(
				{ id, kind: 'skill' },
				sources.get(itemKey('skill', id)) ?? [],
				undefined,
				covered,
			);
			expect(row).toMatchObject({ launches: 0, referenced: true });
			expect(row.disposition).not.toBe('candidate-for-retirement');
		}
	});

	test('usage merges window counts with all-time last launches', () => {
		const usage = usageByItem(
			[{ lastUsedAt: 9, resourceId: 'r', resourceType: 'recipe', total: 4 }],
			[
				{ lastUsedAt: 9, resourceId: 'r', resourceType: 'recipe', total: 7 },
				{ lastUsedAt: 2, resourceId: 's', resourceType: 'skill', total: 1 },
				{ lastUsedAt: 3, resourceId: 'x', resourceType: 'run', total: 1 },
			],
			itemKey,
		);
		expect(usage.get('recipe:r')).toEqual({ lastUsedAt: 9, launches: 4 });
		expect(usage.get('skill:s')).toEqual({ lastUsedAt: 2, launches: 0 });
		expect(usage.size).toBe(2);
	});
});

describe('catalog-usage report', () => {
	test('with the panel unreachable, the report keeps references and retires nothing', async () => {
		const references = await collectReferences(root);
		const window = windowCoverage(90, 'connect ECONNREFUSED 127.0.0.1');
		const rows = references.items.map((item) =>
			classifyItem(
				item,
				references.sources.get(itemKey(item.kind, item.id)) ?? [],
				undefined,
				window,
			),
		);
		expect(rows.every((row) => row.launches === null && row.lastInvoked === null)).toBe(true);
		expect(rows.some((row) => row.disposition === 'candidate-for-retirement')).toBe(false);
		expect(rows.some((row) => row.referenced)).toBe(true);
		expect(rows.some((row) => row.specialist)).toBe(true);
		const report = renderReport(rows, { date: '2026-12-16', warnings: [], window });
		expect(report).toContain('Telemetry was unreachable (connect ECONNREFUSED 127.0.0.1)');
		expect(report).toContain('0 candidate-for-retirement');
	});

	test('every bundled recipe and skill gets exactly one row', async () => {
		const recipeFiles = (await readdir(join(root, 'recipes'))).filter((f) =>
			f.endsWith('.json'),
		);
		const skills = await listSkillDefinitions(root);
		const { items, warnings } = await collectReferences(root);
		expect(items.filter((item) => item.kind === 'recipe')).toHaveLength(recipeFiles.length);
		expect(items.filter((item) => item.kind === 'skill')).toHaveLength(skills.length);
		expect(new Set(items.map((item) => itemKey(item.kind, item.id))).size).toBe(items.length);
		expect(warnings).toEqual([]);
	});

	test('Director, system and recipe-ref sources come from the sources themselves', async () => {
		const { items, sources } = await collectReferences(root);
		const recipeIds = new Set(
			items.filter((item) => item.kind === 'recipe').map((item) => item.id),
		);
		const director = await directorRecipeIds(root);
		expect(director).toContain('feature-coverage-audit');
		for (const id of director) expect(recipeIds.has(id)).toBe(true);
		const kinds = (id: string): string[] =>
			(sources.get(itemKey('recipe', id)) ?? []).map((s) => s.kind);
		expect(kinds('coding')).toContain('system');
		expect(kinds('feature-coverage-audit')).toContain('director');
		// audit-and-remediate refers to "audit (all)" by its display name.
		expect(sources.get(itemKey('recipe', 'audit-all'))).toContainEqual(
			recipe('audit-and-remediate'),
		);
	});
});

describe('catalog-usage telemetry read', () => {
	async function withPanel(
		answer: () => Promise<Response> | Response,
		run: (baseUrl: string) => Promise<void>,
	): Promise<void> {
		const server = Bun.serve({ fetch: answer, port: 0 });
		try {
			await run(`http://127.0.0.1:${server.port}`);
		} finally {
			await server.stop(true);
		}
	}

	test('a panel that never answers counts as unreachable once the time runs out', async () => {
		await withPanel(
			() => new Promise<Response>(() => {}),
			async (baseUrl) => {
				const started = Date.now();
				await expect(fetchResources(baseUrl, '', '', 200)).rejects.toThrow();
				expect(Date.now() - started).toBeLessThan(5_000);
			},
		);
	});

	test('an answer without a resources list counts as unreachable', async () => {
		await withPanel(
			() => Response.json({ coveredSince: 1, windowStart: 2 }),
			async (baseUrl) => {
				await expect(fetchResources(baseUrl, '', '')).rejects.toThrow(
					'without a resources list',
				);
			},
		);
	});

	test('a null row or an unformattable last launch counts as unreachable', async () => {
		const row = { lastUsedAt: 1, resourceId: 'audit-all', resourceType: 'recipe', total: 2 };
		for (const resources of [
			[row, null],
			[{ ...row, lastUsedAt: 9e15 }],
			[{ ...row, total: -1 }],
		]) {
			await withPanel(
				() => Response.json({ coveredSince: 1, resources, windowStart: 2 }),
				async (baseUrl) => {
					await expect(fetchResources(baseUrl, '', '')).rejects.toThrow('unreadable row');
				},
			);
		}
	});

	test('a coverage value outside the Date range reads as unknown, not as a crash', () => {
		const server = serverWindow({ coveredSince: 9e15, windowStart: -9e15 });
		expect(server).toEqual({ coveredSince: null, windowStart: null });
		expect(windowCoverage(90, server).complete).toBe(false);
	});

	test('a well-formed answer is returned with its coverage values', async () => {
		const body = { coveredSince: 1, resources: [], windowStart: 2 };
		await withPanel(
			() => Response.json(body),
			async (baseUrl) => {
				expect(await fetchResources(baseUrl, '', '')).toEqual(body);
			},
		);
	});
});
