import type { ModeContext } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { FleetSummary } from '../../backend/src/services/director/types.ts';

import {
	evaluateCoverage,
	writeAgentInput,
} from '../../backend/src/services/director/agentInput.ts';
import { readCycleOutput } from '../../backend/src/services/director/cyclePersistence.ts';
import { createDirectorMode } from '../../cli/src/modes/director.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The CLI rewrites the agent's output file through its normalizer before the backend reads it. The
// page tokens must survive that rewrite, or every CLI cycle is recorded as a partial read.

function summary(): FleetSummary {
	const work = Array.from({ length: 60 }, (_, index) => ({
		evidence: { note: 'n'.repeat(400) },
		projectId: 'demo',
		rank: index + 1,
		reason: `rank ${String(index + 1)} ${'r'.repeat(300)}`,
		riskLevel: 'MEDIUM',
		suggestedArgs: null,
		suggestedRecipe: null,
		taskType: 'artifact_maintenance',
		title: `demo: work ${String(index + 1)}`,
	}));
	return {
		aggregateErrors: {},
		fleetAggregations: { fleetHealthScore: 50 },
		generatedAt: '2026-11-12T06:00:00Z',
		prioritizedWork: work,
		priorityOrder: [],
		projects: [{ backlog: {}, projectId: 1, projectName: 'demo', slug: 'demo' }],
		signals: [],
		ttlSeconds: 900,
	} as unknown as FleetSummary;
}

async function runCliMode(
	outputPath: string,
	fleetSummaryPath: string,
	agentOutput: unknown,
): Promise<void> {
	await writeFile(outputPath, JSON.stringify(agentOutput));
	const plan = { director: { fleetSummaryPath, outputPath } } as unknown as RunPlan;
	const result = { events: [], exitCode: 0, filesModified: [] } as unknown as AgentRunResult;
	await createDirectorMode(plan).processResult({} as ModeContext, result);
}

describe('Director page tokens across the CLI handoff', () => {
	test('tokens the agent echoes reach the backend through the CLI rewrite', async () => {
		const dir = await testTempDir('aidd-director-handoff-');
		try {
			const files = await writeAgentInput(dir, 'cycle_h', summary());
			expect(files.pagePaths.length).toBeGreaterThan(1);
			const tokens: string[] = [];
			for (const path of files.pagePaths) {
				const header = (await readFile(path, 'utf8')).split('\n')[0] ?? '';
				tokens.push(header.split(' TOKEN ')[1] ?? '');
			}
			const outputPath = join(dir, 'cycle_h-output.json');
			const agentOutput = (pageTokens: string[]) => ({
				coverage: { pageTokens },
				fleetSummary: {
					byRisk: {},
					byType: {},
					crossProjectPatterns: [],
					totalSuggestions: 0,
				},
				suggestions: [],
			});

			await runCliMode(outputPath, files.indexPath, agentOutput(tokens));
			let read = await readCycleOutput(outputPath);
			expect(read.outputStatus).toBe('ok');
			expect(read.output?.coverage?.pageTokens).toEqual(tokens);
			expect(await evaluateCoverage(dir, 'cycle_h', read.output)).toBe('pages_complete');

			await runCliMode(outputPath, files.indexPath, agentOutput(tokens.slice(1)));
			read = await readCycleOutput(outputPath);
			expect(await evaluateCoverage(dir, 'cycle_h', read.output)).toBe('pages_partial');

			// An extra non-string entry must not be dropped into a complete-looking list.
			const padded = [tokens[0], null, ...tokens.slice(1)] as unknown as string[];
			await runCliMode(outputPath, files.indexPath, agentOutput(padded));
			read = await readCycleOutput(outputPath);
			expect(await evaluateCoverage(dir, 'cycle_h', read.output)).toBe('pages_partial');
		} finally {
			await removeTempTree(dir);
		}
	});
});
