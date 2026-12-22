import { describe, expect, test } from 'bun:test';
import type { AgentEvent } from 'aidd-shared/backends/types';
import type { RunPlan } from 'aidd-shared/plan/types';
import { decideRestedBackend } from 'aidd-shared/provider-rest/decide';
import { readProviderRests, writeProviderRest } from 'aidd-shared/provider-rest/store';

import type { OrchestratorDeps } from '../../cli/src/orchestrator/run/types.ts';
import { testTempDir } from '../_helpers/temp.ts';

import { weeklyLimitExhausted } from '../../cli/src/backends/rate-limit.ts';
import { createRunAccumulator } from '../../cli/src/orchestrator/run/run-accumulator.ts';
import { handleRateLimit, rateLimitEndSummary } from '../../cli/src/orchestrator/run/run-gates.ts';
import {
	WEEKLY_LIMIT_RETRY_WINDOW_MS,
	weeklyLimitEnding,
} from '../../cli/src/orchestrator/run/weekly-limit.ts';

// The text both stopped runs logged seven times each on 2026-11-08 (Phillip #39942).
const WEEKLY =
	'zhipu request failed: HTTP 429 {"error":{"code":"1310","message":"Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-11-11 05:26:28"}}';
const FIVE_HOUR =
	'zhipu request failed: HTTP 429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-11-08 17:02:08"}}';
const FIVE_MINUTES = 5 * 60_000;

function makePlan(backend: string, provider: string | undefined): RunPlan {
	return {
		backend,
		outputPolicy: {
			rateLimitBackoffSeconds: 300,
			rateLimitBufferSeconds: 60,
			timeoutSeconds: 10_800,
		},
		provider,
		stopPolicy: { stopFile: '.aidd/.stop' },
	} as unknown as RunPlan;
}

function makeDeps(dataDir?: string): OrchestratorDeps {
	return {
		...(dataDir === undefined ? {} : { dataDir }),
		store: { hasStopRequested: async () => false },
	} as unknown as OrchestratorDeps;
}

describe('weeklyLimitExhausted', () => {
	test('reads a Zhipu 1310 and its stated reset', () => {
		expect(weeklyLimitExhausted(WEEKLY)).toEqual({ statedReset: '2026-11-11 05:26:28' });
	});

	test('leaves the five-hour limit, other providers and no message alone', () => {
		expect(weeklyLimitExhausted(FIVE_HOUR)).toBeUndefined();
		expect(
			weeklyLimitExhausted('openai request failed: HTTP 429 {"code":"1310"}'),
		).toBeUndefined();
		expect(weeklyLimitExhausted(undefined)).toBeUndefined();
	});
});

describe('weeklyLimitEnding', () => {
	test('twelve weekly limits five minutes apart wait; the thirteenth, an hour on, ends the run', async () => {
		const acc = createRunAccumulator('run-test', 0);
		const t0 = 1_800_000_000_000;
		for (let i = 0; i < 12; i++) {
			const at = t0 + i * FIVE_MINUTES;
			expect(
				await weeklyLimitEnding(
					makeDeps(),
					makePlan('native', 'zhipu'),
					acc,
					WEEKLY,
					'native',
					at,
				),
			).toBeUndefined();
		}
		const summary = await weeklyLimitEnding(
			makeDeps(),
			makePlan('native', 'zhipu'),
			acc,
			WEEKLY,
			'native',
			t0 + WEEKLY_LIMIT_RETRY_WINDOW_MS,
		);
		expect(summary).toStartWith(
			'zai weekly limit exhausted (HTTP 429, code 1310): 60 min of retries failed; stated reset 2026-11-11 05:26:28 (read as UTC+8); ',
		);
	});

	test('any other rate limit restarts the hour', async () => {
		const acc = createRunAccumulator('run-test', 0);
		const t0 = 1_800_000_000_000;
		await weeklyLimitEnding(makeDeps(), makePlan('native', 'zhipu'), acc, WEEKLY, 'native', t0);
		await weeklyLimitEnding(
			makeDeps(),
			makePlan('native', 'zhipu'),
			acc,
			FIVE_HOUR,
			'native',
			t0 + 30 * 60_000,
		);
		expect(acc.weeklyLimitSinceMs).toBeUndefined();
		const at = t0 + WEEKLY_LIMIT_RETRY_WINDOW_MS;
		expect(
			await weeklyLimitEnding(
				makeDeps(),
				makePlan('native', 'zhipu'),
				acc,
				WEEKLY,
				'native',
				at,
			),
		).toBeUndefined();
		expect(acc.weeklyLimitSinceMs).toBe(at);
	});

	test('the hour up on native over zhipu rests native for an hour', async () => {
		const dataDir = await testTempDir('weekly-limit-rest-');
		const acc = createRunAccumulator('run-test', 0);
		acc.weeklyLimitSinceMs = Date.now() - WEEKLY_LIMIT_RETRY_WINDOW_MS;
		const summary = await weeklyLimitEnding(
			makeDeps(dataDir),
			makePlan('native', 'zhipu'),
			acc,
			WEEKLY,
			'native',
		);
		const rests = await readProviderRests(dataDir);
		expect(rests.map((rest) => [rest.backend, rest.source, rest.reason])).toEqual([
			['native', 'rate_limit', 'zai weekly limit exhausted (code 1310)'],
		]);
		const minutes = (Date.parse(rests[0]?.until ?? '') - Date.now()) / 60_000;
		expect(minutes).toBeGreaterThan(59);
		expect(minutes).toBeLessThanOrEqual(60);
		expect(summary).toEndWith(`native rests until ${rests[0]?.until ?? ''}`);
	});

	test('native on another provider, or an unnamed backend, ends the run without a rest', async () => {
		for (const [plan, limited, reason] of [
			[
				makePlan('native', 'openai'),
				'native',
				'no rest: the run used native on openai, not native on zhipu',
			],
			[
				makePlan('native', 'zhipu'),
				undefined,
				'no rest: this run does not name the limited backend',
			],
		] as const) {
			const dataDir = await testTempDir('weekly-limit-norest-');
			const acc = createRunAccumulator('run-test', 0);
			acc.weeklyLimitSinceMs = Date.now() - WEEKLY_LIMIT_RETRY_WINDOW_MS;
			const summary = await weeklyLimitEnding(makeDeps(dataDir), plan, acc, WEEKLY, limited);
			expect(summary).toEndWith(reason);
			expect(await readProviderRests(dataDir)).toEqual([]);
		}
	});
});

describe('the native rest after an hour of weekly limits', () => {
	async function endedRun(dataDir: string): Promise<void> {
		const acc = createRunAccumulator('run-test', 0);
		acc.weeklyLimitSinceMs = Date.now() - WEEKLY_LIMIT_RETRY_WINDOW_MS;
		await weeklyLimitEnding(
			makeDeps(dataDir),
			makePlan('native', 'zhipu'),
			acc,
			WEEKLY,
			'native',
		);
	}

	test('keeps a longer native rest already in place', async () => {
		const dataDir = await testTempDir('weekly-limit-longer-');
		const until = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
		await writeProviderRest(dataDir, {
			backend: 'native',
			reason: 'rested by hand',
			setAt: new Date().toISOString(),
			source: 'manual',
			until,
		});
		await endedRun(dataDir);
		const rests = await readProviderRests(dataDir);
		expect(rests.map((rest) => [rest.backend, rest.source, rest.until])).toEqual([
			['native', 'manual', until],
		]);
	});

	test('withholds every native launch for its hour, whatever provider it would use', async () => {
		const dataDir = await testTempDir('weekly-limit-scope-');
		await endedRun(dataDir);
		// The launch decision is given a backend, never a provider, so native on openai or xai is
		// refused exactly as native on zhipu is. This is the breadth Phillip's #40006 decides.
		const decision = decideRestedBackend({
			ignoreRest: false,
			now: new Date(),
			personPicked: true,
			requested: 'native',
			rests: await readProviderRests(dataDir),
			substitutes: { native: ['codex', 'claude-code'] },
		});
		expect(decision.kind).toBe('refuse');
		const scheduled = decideRestedBackend({
			ignoreRest: false,
			now: new Date(),
			personPicked: false,
			requested: 'native',
			rests: await readProviderRests(dataDir),
			substitutes: { native: ['codex', 'claude-code'] },
		});
		expect(scheduled).toMatchObject({ backend: 'codex', kind: 'run' });
	});
});

describe('handleRateLimit with an hour of weekly limits', () => {
	test('ends the run with the weekly-limit summary instead of sleeping', async () => {
		const acc = createRunAccumulator('run-test', Date.now());
		acc.weeklyLimitSinceMs = Date.now() - WEEKLY_LIMIT_RETRY_WINDOW_MS;
		const events = [
			{ meta: WEEKLY, reason: 'rate_limit', type: 'error' } as unknown as AgentEvent,
		];
		const plan = makePlan('native', 'zhipu');
		const startedAt = Date.now();
		const rate = await handleRateLimit(
			makeDeps(),
			plan,
			events,
			new AbortController(),
			13,
			Date.now(),
			undefined,
			acc,
		);
		expect(Date.now() - startedAt).toBeLessThan(5000);
		expect(rate.weeklyLimitSummary).toStartWith(
			'zai weekly limit exhausted (HTTP 429, code 1310)',
		);
		expect(rateLimitEndSummary('rate limited', plan, rate)).toBe(
			`rate limited; ${rate.weeklyLimitSummary ?? ''}`,
		);
	});
});
