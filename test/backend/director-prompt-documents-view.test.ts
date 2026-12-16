import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { DirectorPrioritizedWork } from '../../backend/src/services/director/priority/types.ts';
import type {
	FleetSummary,
	FleetSummaryProject,
} from '../../backend/src/services/director/types.ts';

// Every field the Director agent's paged view carries must be described in prompts/director.md,
// or an agent reads values it was never told the meaning of. Each list below must name every key
// of its type: the `Exhaustive` checks fail the typecheck when the summary gains a field, which
// sends whoever adds it here, and then this test sends them to the prompt.

type Exhaustive<Listed, All> = [Exclude<All, Listed>] extends [never] ? true : never;

const HEADER_KEYS = [
	'aggregateErrors',
	'fleetAggregations',
	'generatedAt',
	'priorityOrder',
	'signals',
	'ttlSeconds',
] as const;
const PROJECT_KEYS = [
	'artifactCheck',
	'artifactHealth',
	'auditFindings',
	'auditHealth',
	'backlog',
	'completedCount',
	'dependencyBlockedCount',
	'featureCompletion',
	'featureCount',
	'featureCoverageAuditAgeDays',
	'lastRunResult',
	'phase',
	'priorityHealth',
	'profile',
	'projectId',
	'projectName',
	'slug',
] as const;
const WORK_KEYS = [
	'evidence',
	'projectId',
	'projectName',
	'rank',
	'reason',
	'riskLevel',
	'suggestedArgs',
	'suggestedRecipe',
	'taskType',
	'title',
] as const;
// The short artifact entry the view keeps (agentInput.ts directorAgentView).
const ARTIFACT_KEYS = ['ageDays', 'freshness', 'label', 'severity'] as const;

const headerIsExhaustive: Exhaustive<
	(typeof HEADER_KEYS)[number],
	Exclude<keyof FleetSummary, 'prioritizedWork' | 'projects'>
> = true;
const projectIsExhaustive: Exhaustive<(typeof PROJECT_KEYS)[number], keyof FleetSummaryProject> =
	true;
const workIsExhaustive: Exhaustive<(typeof WORK_KEYS)[number], keyof DirectorPrioritizedWork> =
	true;

async function documentedShape(): Promise<Record<string, unknown>> {
	const prompt = await readFile(join(import.meta.dir, '../../prompts/director.md'), 'utf8');
	const step1 = prompt.slice(prompt.indexOf('## STEP 1'));
	const block = /```json\n([\s\S]*?)\n```/.exec(step1)?.[1] ?? '';
	return JSON.parse(block) as Record<string, unknown>;
}

describe('prompts/director.md documents every field of the agent view', () => {
	test('the key lists cover their types', () => {
		expect([headerIsExhaustive, projectIsExhaustive, workIsExhaustive]).toEqual([
			true,
			true,
			true,
		]);
	});

	test('header, project, work and artifact fields are all in the documented shape', async () => {
		const shape = await documentedShape();
		const project = (shape['projects'] as Record<string, unknown>[])[0] ?? {};
		const work = (shape['prioritizedWork'] as Record<string, unknown>[])[0] ?? {};
		const check = project['artifactCheck'] as Record<string, unknown>;
		const artifact = (check['artifacts'] as Record<string, unknown>[])[0] ?? {};
		const missing = [
			...HEADER_KEYS.filter((key) => !(key in shape)).map((key) => `summary.${key}`),
			...PROJECT_KEYS.filter((key) => !(key in project)).map((key) => `projects[].${key}`),
			...WORK_KEYS.filter((key) => !(key in work)).map((key) => `prioritizedWork[].${key}`),
			...ARTIFACT_KEYS.filter((key) => !(key in artifact)).map(
				(key) => `projects[].artifactCheck.artifacts[].${key}`,
			),
		];
		expect(missing).toEqual([]);
	});
});
