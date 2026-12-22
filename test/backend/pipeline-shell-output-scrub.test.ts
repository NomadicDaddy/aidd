import type { ModeContext } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';
import type { RunPlan } from 'aidd-shared/plan/types';

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { CycleExecutorDeps } from '../../backend/src/services/director/cycleExecutor.ts';
import type { WebSocketHub } from '../../backend/src/webSocketHub.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { directorCycles, suggestions } from '../../backend/src/db/schema.ts';
import { lastMeaningfulLines } from '../../backend/src/services/appLauncher/launchProcess.ts';
import { executeCycle } from '../../backend/src/services/director/cycleExecutor.ts';
import { failCycle } from '../../backend/src/services/director/cycleFailure.ts';
import { maxProfileTextLength } from '../../backend/src/services/director/helpers.ts';
import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import { createDirectorMode } from '../../cli/src/modes/director.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// audit-secret-handling-retention-1793522799-pipeline-shell-step-and-director-text-reaches-storage-
// and-later-prompts-unscrubb: each retained value is scrubbed where it is produced, and each test
// reads it back from where it is kept. The sentinels are assembled at runtime and synthetic.
const sentinel = ['sk', 'SYNTHETICRETAINEDVALUE01234'].join('-');
const suggestion = (text: string) => ({
	description: `do the work ${text}`,
	evidence: { note: text },
	projectId: 'demo',
	reasoning: `because ${text}`,
	riskLevel: 'MEDIUM' as const,
	taskType: 'artifact_maintenance' as const,
	title: `demo: rotate ${text}`,
});

describe('pipeline shell steps', () => {
	test('a shell step stores and forwards no secret, and harmless output is unchanged', async () => {
		const dir = await testTempDir('aidd-shell-scrub-');
		try {
			const runner = new ShellCommandRunner({
				activeShellProcesses: new Map(),
				getAllowedRoots: () => [dir],
			});
			const result = await runner.run(
				`printf '%s\\n' 'harmless-output ${sentinel}'; printf '%s\\n' 'failed with ${sentinel}' 1>&2; exit 3`,
				dir,
				'scrub',
			);
			expect(result.ok).toBe(false);
			expect(result.outputSummary).toContain('harmless-output [REDACTED]');
			expect(result.outputSummary).not.toContain(sentinel);
			expect(result.errorMessage).toBe('failed with [REDACTED]');
		} finally {
			await removeTempTree(dir);
		}
	});
});

describe('app start failure output', () => {
	test('the whole output is scrubbed before the last lines are chosen', () => {
		// The Bearer rule spans the line break, so a tail taken first would keep the bare token.
		const output = `starting\nAuthorization header Bearer\n${sentinel.slice(3)}\nnext\n`;
		const tail = lastMeaningfulLines(output, 2);
		expect(tail).not.toContain(sentinel.slice(3));
		expect(tail).toBe('Authorization header [REDACTED]\nnext');
	});
});

describe('Director cycle persistence', () => {
	function database() {
		const sqlite = new Database(':memory:');
		migrateWebDatabase(sqlite);
		return { sqlite, ...wrapWebDatabase(sqlite) };
	}

	test('the cycle command stores no secret in the failure reason or a suggestion', async () => {
		const { commands, db, sqlite } = database();
		try {
			await db.insert(directorCycles).values({
				id: 'scrub',
				initiator: 'operator',
				startedAt: Date.now() - 1000,
				status: 'running',
			});
			await commands.persistCycleResult({
				createdAt: Date.now(),
				cycleId: 'scrub',
				cycleUpdate: {
					completedAt: Date.now(),
					failureReason: null,
					fleetHealthScore: 90,
					inputCoverage: null,
					status: 'completed',
					totalSuggestions: 1,
				},
				dedupWindowMs: 0,
				suggestions: [suggestion(sentinel)],
			});
			const rows = await db.select().from(suggestions);
			expect(JSON.stringify(rows)).not.toContain(sentinel);
			expect(rows[0]?.title).toBe('demo: rotate [REDACTED]');
		} finally {
			sqlite.close();
		}
	});

	test('a thrown cycle failure is stored with no secret', async () => {
		const { db, sqlite } = database();
		try {
			await db.insert(directorCycles).values({
				id: 'thrown',
				initiator: 'operator',
				startedAt: Date.now() - 1000,
				status: 'running',
			});
			const hub = { broadcast: () => undefined } as unknown as WebSocketHub;
			await failCycle(db, hub, 'thrown', new Error(`provider rejected ${sentinel}`));
			const row = (
				await db.select().from(directorCycles).where(eq(directorCycles.id, 'thrown'))
			)[0];
			expect(row?.failureReason).toBe('provider rejected [REDACTED]');
		} finally {
			sqlite.close();
		}
	});

	test('the direct cycle prompts, writes and persists the scrubbed context and output', async () => {
		const dir = await testTempDir('aidd-cycle-scrub-');
		const prompts: string[] = [];
		const persisted: unknown[] = [];
		try {
			const deps = {
				autoLaunchSuggestions: async () => undefined,
				chatService: {
					recentChatMessages: async () => [
						{ content: `use ${sentinel}`, createdAt: Date.now(), role: 'user' },
					],
				},
				deleteActiveStage() {},
				directAiService: {
					async completeJson(request: { prompt: string }) {
						prompts.push(request.prompt);
						return {
							fleetSummary: { crossProjectPatterns: [] },
							suggestions: [suggestion(sentinel)],
						};
					},
					isSurfaceEnabled: () => true,
					resolveSurfaceMeta: () => ({
						model: 'm',
						provider: 'test',
						reasoningEffort: 'low',
					}),
				},
				disposed: () => false,
				getConfig: () => ({ web: { dataDir: dir } }),
				persistCycleResult: async (_id: string, _summary: unknown, output: unknown) => {
					persisted.push(output);
				},
				profileService: {
					getProfile: async () => ({ backend: 'native', reasoningEffort: 'low' }),
				},
				setCycleStage() {},
			} as unknown as CycleExecutorDeps;
			const fleetSummary = {
				fleetAggregations: { fleetHealthScore: 90 },
				projects: [],
			} as never;
			// The directive is over its 8,000-character cap with the cut inside the secret (Morticia
			// #70895), so only a scrub before the cut keeps the 12-character fragment out.
			const directive = `${'f'.repeat(maxProfileTextLength - 13)} ${sentinel}`;
			const input = { directive, sessionId: 'session_s' };
			const provenance = { initiator: 'operator', launcher: TEST_LAUNCHER } as const;
			await executeCycle(deps, 'cycle_s', dir, fleetSummary, input, dir, provenance);
			expect(prompts).toHaveLength(1);
			expect(prompts[0]).toContain('use [REDACTED]');
			expect(prompts[0]).not.toContain(sentinel.slice(0, 12));
			expect(prompts[0]).toContain('ffff [REDACTED]');
			for (const name of ['cycle_s-context.json', 'cycle_s-output.json']) {
				expect(await readFile(join(dir, name), 'utf8')).not.toContain(
					sentinel.slice(0, 12),
				);
			}
			expect(JSON.stringify(persisted)).not.toContain(sentinel);
			expect(JSON.stringify(persisted)).toContain('demo: rotate [REDACTED]');
		} finally {
			await removeTempTree(dir);
		}
	});

	test('CLI director mode writes and returns the scrubbed output', async () => {
		const dir = await testTempDir('aidd-cli-director-scrub-');
		try {
			const outputPath = join(dir, 'cycle_c-output.json');
			await writeFile(
				outputPath,
				JSON.stringify({
					fleetSummary: {
						byRisk: {},
						byType: {},
						crossProjectPatterns: [],
						totalSuggestions: 1,
					},
					// The second title is over its 200-character cap with the cut inside the secret.
					suggestions: [
						suggestion(sentinel),
						{
							...suggestion('long'),
							projectId: 'other',
							title: `${'d'.repeat(187)} ${sentinel}`,
						},
					],
				}),
			);
			const plan = { director: { fleetSummaryPath: join(dir, 'fs.json'), outputPath } };
			const result = {
				events: [],
				exitCode: 0,
				filesModified: [],
			} as unknown as AgentRunResult;
			const processed = await createDirectorMode(plan as unknown as RunPlan).processResult(
				{} as ModeContext,
				result,
			);
			// A fragment too short for the `sk-` rule: only scrubbing before the cut keeps it out.
			expect(await readFile(outputPath, 'utf8')).not.toContain(sentinel.slice(0, 12));
			expect(JSON.stringify(processed)).not.toContain(sentinel.slice(0, 12));
			expect(JSON.stringify(processed)).toContain(`${'d'.repeat(187)} [REDACTED]`);
			expect(JSON.stringify(processed)).toContain('demo: rotate [REDACTED]');
		} finally {
			await removeTempTree(dir);
		}
	});
});
