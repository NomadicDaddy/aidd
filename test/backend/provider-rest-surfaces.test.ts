import type { ResolvedConfig } from 'aidd-shared/config';

import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig } from 'aidd-shared/config';
import { formatRestUntil } from 'aidd-shared/provider-rest/decide';
import { writeProviderRest } from 'aidd-shared/provider-rest/store';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Elysia } from 'elysia';

import type { AuditService } from '../../backend/src/services/auditService.ts';
import type { DirectiveLaunchService } from '../../backend/src/services/directiveLaunchService.ts';
import type { PipelineService } from '../../backend/src/services/pipelineService.ts';
import type { SkillLaunchService } from '../../backend/src/services/skillLaunchService.ts';

import { applyProviderRest } from '../../cli/src/provider-rest.ts';
import { errorHandlerPlugin } from '../../backend/src/plugins/errorHandler.ts';
import { resolveLaunchRest } from '../../backend/src/services/run/launchRest.ts';
import { ScheduledTaskDispatcher } from '../../backend/src/services/scheduled/dispatch.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// The same refusal reaches every surface: a standing launch on native, resting for its weekly
// limit, with no substitute allowed in config. On 353b586e each of these moved to codex instead.
const message =
	/^native is resting until (?:\d{4}-\d\d-\d\d )?\d\d:\d\d \(weekly limit\); no substitute is allowed/;

async function restingNative(
	substitutes?: ResolvedConfig['providerRestSubstitutes'],
): Promise<{ config: ResolvedConfig; until: string }> {
	const dataDir = await testTempDir('provider-rest-surfaces-');
	const now = Date.now();
	const until = new Date(now + 60 * 60_000).toISOString();
	await writeProviderRest(dataDir, {
		backend: 'native',
		reason: 'weekly limit',
		source: 'rate_limit',
		setAt: new Date(now).toISOString(),
		until,
	});
	const config: ResolvedConfig = {
		cli: 'native',
		dirtyTreeThreshold: 50,
		idleNudgeTimeoutSeconds: 600,
		idleTimeoutSeconds: 900,
		maxConsecutiveTimeoutRetries: 2,
		maxIterations: null,
		noClean: false,
		noWorkBackoffMs: 30_000,
		...(substitutes === undefined ? {} : { providerRestSubstitutes: substitutes }),
		quitOnAbort: 0,
		rateLimitBackoffSeconds: 300,
		rateLimitBufferSeconds: 60,
		reasoningEffort: 'low',
		timeoutSeconds: 3600,
		web: { ...defaultWebConfig, dataDir },
	};
	return { config, until };
}

function standingLaunch(config: ResolvedConfig) {
	return resolveLaunchRest(
		config,
		config.web.dataDir,
		'coding',
		{ projectDir: 'D:/p' },
		'standing',
	);
}

function dispatcherLaunching(config: ResolvedConfig): ScheduledTaskDispatcher {
	const directive = {
		launchDirective: async () => {
			await standingLaunch(config);
			return { id: 'directive-run' };
		},
	} as unknown as DirectiveLaunchService;
	return new ScheduledTaskDispatcher(
		{} as unknown as AuditService,
		{} as unknown as PipelineService,
		{} as unknown as SkillLaunchService,
		directive,
		() => 'D:/no-project',
	);
}

describe('a standing launch on a resting backend with no substitute allowed', () => {
	const errors: string[] = [];
	afterEach(() => {
		errors.length = 0;
	});

	test('the panel answers 409 naming the requested backend, its reason and its end', async () => {
		const { config, until } = await restingNative();
		const app = new Elysia()
			.use(errorHandlerPlugin)
			.post('/launch', async () => await standingLaunch(config));
		const response = await app.handle(
			new Request('http://localhost/launch', { method: 'POST' }),
		);
		expect(response.status).toBe(409);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body).toMatchObject({
			alternative: null,
			backend: 'native',
			code: 'provider_resting',
			reason: 'weekly limit',
			until,
		});
		expect(String(body.error)).toMatch(message);
	});

	test('the CLI exits 2 and says why on stderr', async () => {
		const { config } = await restingNative();
		const stderr = spyOn(console, 'error').mockImplementation((line: unknown) => {
			errors.push(String(line));
		});
		try {
			const outcome = await applyProviderRest(parseArgs([]), config, '.', () => {
				throw new Error('a refused run must not re-resolve its config');
			});
			expect(outcome).toEqual({ exitCode: 2 });
		} finally {
			stderr.mockRestore();
		}
		expect(errors).toHaveLength(1);
		expect(errors[0]?.replace(/^Error: /, '')).toMatch(message);
		expect(errors[0]).toEndWith('pass --ignore-rest to run anyway.');
	});

	// scheduled/runtime.ts stores these errors on the execution as dispatchErrorsJson.
	test('the scheduler records the refusal on the execution instead of running elsewhere', async () => {
		const { config } = await restingNative();
		const result = await dispatcherLaunching(config).dispatch({
			executionId: 'execution',
			launcher: TEST_LAUNCHER,
			projectPaths: ['D:/one'],
			scope: 'explicit',
			target: { executionIntent: 'review-only', prompt: 'Report.', type: 'directive' },
			trigger: 'scheduled',
		});
		expect(result.children).toEqual([]);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]?.replace(/^D:\/one: /, '')).toMatch(message);
	});

	test('an allowed substitute still takes it, on its own model', async () => {
		const { config } = await restingNative({ native: ['codex'] });
		const launched = await standingLaunch(config);
		expect(launched.target.backend).toBe('codex');
		expect(launched.substitution?.from).toBe('native');
	});

	// codex's rest ends before native's, so the details must still describe native while the
	// message names codex's earlier end as the first chance to run.
	test('with every allowed substitute resting, the 409 keeps native and names the earlier end', async () => {
		const { config, until } = await restingNative({ native: ['codex'] });
		const now = Date.now();
		const codexUntil = new Date(now + 20 * 60_000).toISOString();
		await writeProviderRest(config.web.dataDir, {
			backend: 'codex',
			reason: 'quota',
			source: 'rate_limit',
			setAt: new Date(now).toISOString(),
			until: codexUntil,
		});
		const app = new Elysia()
			.use(errorHandlerPlugin)
			.post('/launch', async () => await standingLaunch(config));
		const response = await app.handle(
			new Request('http://localhost/launch', { method: 'POST' }),
		);
		expect(response.status).toBe(409);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body).toMatchObject({
			alternative: null,
			backend: 'native',
			reason: 'weekly limit',
			until,
		});
		const codexEnds = formatRestUntil(codexUntil, new Date());
		expect(String(body.error)).toStartWith('native is resting until ');
		expect(String(body.error)).toContain('(weekly limit); every substitute allowed for it');
		expect(String(body.error)).toEndWith(`the first rest ends at ${codexEnds} (codex)`);
	});
});
