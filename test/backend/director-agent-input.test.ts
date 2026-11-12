import { directorInputCoverages } from 'aidd-shared';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';

import type { FleetSummary } from '../../backend/src/services/director/types.ts';

import {
	agentInputLines,
	directorAgentView,
	evaluateCoverage,
	LINE_MAX_CHARS,
	PAGE_MAX_BYTES,
	PAGE_MAX_LINES,
	paginate,
	writeAgentInput,
} from '../../backend/src/services/director/agentInput.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// A summary the size of the 11-12 one (about 590 KB) and twice that, with the per-file artifact
// lists, repeated profiles and multi-kilobyte lines that made one read show only its head.
function fleetSummary(scale: number): FleetSummary {
	const projectCount = 52 * scale;
	const workCount = 156 * scale;
	const profile = { notes: 'n'.repeat(330), source: 'manual', updatedAt: '2026-11-01' };
	const projects = Array.from({ length: projectCount }, (_, index) => ({
		artifactCheck: {
			artifacts: Array.from({ length: 12 }, (__, a) => ({
				ageDays: 70 + a,
				exists: a !== 11,
				freshness: a < 8 ? 'fresh' : 'stale',
				label: `artifact-${String(a)}.md`,
				mtime: '2026-09-01T00:00:00Z',
				path: `.aidd/artifact-${String(a)}.md`,
				severity: a % 2 === 0 ? 'required' : 'recommended',
				sizeBytes: 1000 + a,
			})),
			checkedAt: '2026-11-12T06:00:00Z',
			staleThresholdDays: 30,
			summary: { fresh: 8, missing: 2, present: 10, requiredMissing: 0, stale: 2, total: 12 },
		},
		backlog: { feature: Array.from({ length: 20 }, (__, b) => `feature-${String(b)}`) },
		profile,
		projectId: `id-${String(index)}`,
		projectName: `project-${String(index)}`,
		slug: `project-${String(index)}`,
	}));
	const prioritizedWork = Array.from({ length: workCount }, (_, index) => ({
		evidence: {
			artifact: { list: 'a'.repeat(400) },
			profile,
			top: { reason: 'r'.repeat(1500) },
		},
		projectId: `project-${String(index % projectCount)}`,
		rank: index + 1,
		reason: `rank ${String(index + 1)} ${'x'.repeat(150)}`,
		riskLevel: 'MEDIUM',
		suggestedArgs: null,
		suggestedRecipe: 'reconcile-project-artifacts',
		taskType: 'artifact_maintenance',
		title: `project-${String(index % projectCount)}: work ${String(index + 1)}`,
	}));
	return {
		aggregateErrors: {},
		fleetAggregations: {
			approvalCounts: { approved: 0, launched: 0, pending: 15 },
			featurePassRate: 71,
			fleetHealthScore: 30,
			priorityHealth: { band: 'artifact_unhealthy' },
			projectCount,
		},
		generatedAt: '2026-11-12T06:00:00Z',
		prioritizedWork,
		priorityOrder: ['audit_backlog'],
		projects,
		signals: [],
		ttlSeconds: 900,
	} as unknown as FleetSummary;
}

/** Rebuild the summary the agent would see from the page lines. */
function reassemble(lines: string[]): FleetSummary {
	const joined: string[] = [];
	for (const line of lines) {
		const piece = line.startsWith('⟶ ') ? line.slice(2) : line;
		if (line.startsWith('⟶ ')) joined[joined.length - 1] += piece;
		else joined.push(piece);
		const last = joined.length - 1;
		if (joined[last]?.endsWith(' ⟶')) joined[last] = joined[last].slice(0, -2);
	}
	const view: Record<string, unknown> = { prioritizedWork: [], projects: [] };
	for (const line of joined) {
		const space = line.indexOf(' ');
		const kind = line.slice(0, space);
		const value = JSON.parse(line.slice(space + 1)) as unknown;
		if (kind === 'HEADER') Object.assign(view, value);
		else if (kind === 'WORK') (view['prioritizedWork'] as unknown[]).push(value);
		else if (kind === 'PROJECT') (view['projects'] as unknown[]).push(value);
		else throw new Error(`unknown line kind ${kind}`);
	}
	return view as unknown as FleetSummary;
}

describe('Director agent input pages', () => {
	test.each([1, 2])('at %ix today, every rank and project reaches the pages', (scale) => {
		const summary = fleetSummary(scale);
		expect(JSON.stringify(summary, null, 2).length).toBeGreaterThan(500_000 * scale);
		const pages = paginate(agentInputLines(directorAgentView(summary)));
		const rebuilt = reassemble(pages.flat());
		expect(rebuilt).toEqual(directorAgentView(summary));
		expect(rebuilt.prioritizedWork.map((work) => work.rank)).toEqual(
			summary.prioritizedWork.map((work) => work.rank),
		);
		expect(rebuilt.projects.map((project) => project.slug)).toEqual(
			summary.projects.map((project) => project.slug),
		);
	});

	test('wrapping never splits a surrogate pair', async () => {
		const summary = fleetSummary(1);
		const work = summary.prioritizedWork[0];
		if (!work) throw new Error('fixture needs a work item');
		// Odd offsets put a wrap boundary inside a pair unless the wrapper steps back.
		work.reason = `a${'😀é漢'.repeat(1200)}`;
		const lines = agentInputLines(directorAgentView(summary));
		for (const line of lines) {
			const body = line.replace(/^⟶ /, '').replace(/ ⟶$/, '');
			expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(body)).toBe(false);
		}
		expect(reassemble(lines).prioritizedWork[0]?.reason).toBe(work.reason);
		const folder = await testTempDir('aidd-director-input-');
		try {
			const files = await writeAgentInput(folder, 'cycle_emoji', summary);
			for (const path of files.pagePaths) {
				expect(await readFile(path, 'utf8')).not.toContain('�');
			}
		} finally {
			await removeTempTree(folder);
		}
	});

	test('every page and line fits the smallest CLI read', () => {
		const pages = paginate(agentInputLines(directorAgentView(fleetSummary(2))));
		expect(pages.length).toBeGreaterThan(1);
		for (const page of pages) {
			expect(page.length).toBeLessThan(PAGE_MAX_LINES);
			expect(Buffer.byteLength(page.join('\n'), 'utf8')).toBeLessThan(PAGE_MAX_BYTES);
			for (const line of page) expect(line.length).toBeLessThanOrEqual(LINE_MAX_CHARS);
		}
	});

	test('the view drops repeated evidence and keeps artifacts that need attention', () => {
		const summary = fleetSummary(1);
		const view = directorAgentView(summary);
		expect(view.prioritizedWork[0]?.evidence).toEqual({ top: { reason: 'r'.repeat(1500) } });
		const check = view.projects[0]?.artifactCheck as unknown as Record<string, unknown>;
		expect(check['artifacts']).toEqual([
			{ ageDays: 78, freshness: 'stale', label: 'artifact-8.md', severity: 'required' },
			{ ageDays: 79, freshness: 'stale', label: 'artifact-9.md', severity: 'recommended' },
			{ ageDays: 80, freshness: 'stale', label: 'artifact-10.md', severity: 'required' },
			{ ageDays: 81, freshness: 'missing', label: 'artifact-11.md', severity: 'recommended' },
		]);
		expect(check['summary']).toEqual(
			(summary.projects[0]?.artifactCheck as unknown as Record<string, unknown>)['summary'],
		);
		expect(view.projects[0]?.profile).toEqual(summary.projects[0]?.profile);
		expect(summary.prioritizedWork[0]?.evidence['profile']).toBeDefined();
	});

	test('evidence.top is dropped only when it repeats the project backlog list', () => {
		const summary = fleetSummary(1);
		const backlogTop = [{ id: 'audit-1', priority: 2, title: 'A finding' }];
		const project = summary.projects[0] as unknown as Record<string, unknown>;
		project['backlog'] = { audit: { count: 1, top: backlogTop } };
		const [repeated, unique] = summary.prioritizedWork;
		if (!repeated || !unique) throw new Error('fixture needs two work items');
		repeated.projectId = 'project-0';
		repeated.evidence['top'] = structuredClone(backlogTop);
		unique.projectId = 'project-0';
		unique.evidence['top'] = [{ id: 'audit-2', priority: 3, title: 'Another' }];
		const view = directorAgentView(summary);
		expect(view.prioritizedWork[0]?.evidence['top']).toBeUndefined();
		expect(view.prioritizedWork[1]?.evidence['top']).toEqual(unique.evidence['top']);
	});
});

describe('Director cycle coverage', () => {
	let dir = '';
	afterEach(async () => {
		if (dir) await removeTempTree(dir);
		dir = '';
	});

	async function writtenTokens(): Promise<string[]> {
		dir = await testTempDir('aidd-director-input-');
		const files = await writeAgentInput(dir, 'cycle_x', fleetSummary(1));
		const index = await readFile(files.indexPath, 'utf8');
		for (const path of files.pagePaths) expect(index).toContain(path);
		const tokens: string[] = [];
		for (const path of files.pagePaths) {
			const header = (await readFile(path, 'utf8')).split('\n')[0] ?? '';
			const match = /^PAGE (\d+)\/(\d+) TOKEN ([0-9a-f]+)$/.exec(header);
			expect(match?.[2]).toBe(String(files.pagePaths.length));
			tokens.push(match?.[3] ?? '');
		}
		return tokens;
	}

	const output = (pageTokens?: string[]) =>
		({
			...(pageTokens ? { coverage: { pageTokens } } : {}),
			fleetSummary: { byRisk: {}, byType: {}, crossProjectPatterns: [], totalSuggestions: 0 },
			suggestions: [],
		}) as never;

	test('complete only when every token comes back in page order', async () => {
		const tokens = await writtenTokens();
		expect(tokens.length).toBeGreaterThan(5);
		const verdict = (pageTokens?: string[]) =>
			evaluateCoverage(dir, 'cycle_x', output(pageTokens));
		expect(await verdict(tokens)).toBe('pages_complete');
		expect(await verdict(tokens.slice(0, 3))).toBe('pages_partial');
		expect(await verdict([...tokens].reverse())).toBe('pages_partial');
		expect(await verdict([...tokens.slice(0, -1), 'deadbeef0000'])).toBe('pages_partial');
		expect(await verdict()).toBe('pages_partial');
	});

	test('a cycle that wrote no pages is not recorded either way', async () => {
		dir = await testTempDir('aidd-director-input-');
		expect(await evaluateCoverage(dir, 'cycle_none', output(['a']))).toBeNull();
		expect(directorInputCoverages).toEqual(['inline', 'pages_complete', 'pages_partial']);
	});
});
