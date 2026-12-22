import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';

import { canonicalProjectPath } from '../../backend/src/paths.ts';
import { tokenizeExtraArgs } from '../../backend/src/services/run/extraArgs.ts';
import { scheduledNoProjectWorkspaceRoot } from '../../backend/src/services/scheduled/noProjectDir.ts';
import { buildPromptInput } from '../../cli/src/orchestrator/run/git.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { noProjectHarness, type NoProjectHarness, settled } from './_helpers/no-project-harness.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// remediation-20261216-native-no-project-run-reaches-fleet, criterion 2: the wider boundary comes
// only from the scheduler's own no-project launch. A fake CLI records the argv it was given in the
// directory it was given, through the real dispatcher and run launcher.
const RECORD_ARGV = `
const __dir = process.argv[process.argv.indexOf('--project-dir') + 1];
const { writeFile } = await import('node:fs/promises');
const { join } = await import('node:path');
await writeFile(join(__dir, 'argv.json'), JSON.stringify(process.argv.slice(2)));
`;

const disposals: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const dispose of disposals.splice(0)) await dispose();
});

async function harness(
	applicationsRoot?: (h: NoProjectHarness) => string,
): Promise<NoProjectHarness> {
	const h = await noProjectHarness(RECORD_ARGV);
	disposals.push(h.dispose);
	if (applicationsRoot !== undefined) h.config.applicationsRoot = applicationsRoot(h);
	return h;
}

/** Dispatches a directive and returns the argv its CLI recorded. */
async function launchedArgv(h: NoProjectHarness, scope: 'explicit' | 'none'): Promise<string[]> {
	const executionId = insertScheduledExecution(h.sqlite, scope);
	const result = await h.dispatcher.dispatch({
		executionId,
		launcher: TEST_LAUNCHER,
		projectPaths: [h.project],
		scope,
		target: { executionIntent: 'review-only', prompt: 'Review the logs.', type: 'directive' },
		trigger: 'manual',
	});
	expect(result.errors).toEqual([]);
	const runId = result.children[0]?.id ?? '';
	await settled(
		() => h.runService.getRun(runId),
		(row) => row.status !== 'queued' && row.status !== 'running',
	);
	const dir = scope === 'none' ? h.own : h.project;
	return JSON.parse(await readFile(join(dir, 'argv.json'), 'utf8')) as string[];
}

function workspaceRootOf(argv: string[]): string | undefined {
	const at = argv.indexOf('--tools-root');
	return at === -1 ? undefined : argv[at + 1];
}

describe('the workspace root a scheduled launch passes', () => {
	test('a no-project occurrence gets the applications root', async () => {
		const h = await harness((h) => h.temp);
		const argv = await launchedArgv(h, 'none');
		expect(workspaceRootOf(argv)).toBe(canonicalProjectPath(h.temp));
	});

	test('an occurrence with a project does not, with the same root configured', async () => {
		const h = await harness((h) => h.temp);
		expect(workspaceRootOf(await launchedArgv(h, 'explicit'))).toBeUndefined();
	});

	test('a no-project occurrence with no applications root configured does not', async () => {
		const h = await harness();
		expect(workspaceRootOf(await launchedArgv(h, 'none'))).toBeUndefined();
	});

	test('nor does one whose applications root does not contain the no-project folder', async () => {
		const h = await harness((h) => h.fleet);
		expect(workspaceRootOf(await launchedArgv(h, 'none'))).toBeUndefined();
	});
});

describe('nothing else can set it', () => {
	test('a launch request cannot pass it in extra args', () => {
		expect(() => tokenizeExtraArgs('--tools-root D:/applications')).toThrow();
		expect(() => tokenizeExtraArgs('--tools-root=D:/applications')).toThrow();
	});

	test('the decision needs the no-project folder', () => {
		expect(scheduledNoProjectWorkspaceRoot(null, '/apps')).toBeUndefined();
		expect(scheduledNoProjectWorkspaceRoot('/apps/aidd/data/x', undefined)).toBeUndefined();
		expect(scheduledNoProjectWorkspaceRoot('/elsewhere/data/x', '/apps')).toBeUndefined();
		expect(scheduledNoProjectWorkspaceRoot('/apps/aidd/data/x', '/apps')).toBe(
			canonicalProjectPath('/apps'),
		);
	});
});

describe('the CLI', () => {
	const config: ResolvedConfig = {
		cli: 'native',
		defaultProvider: 'zhipu',
		dirtyTreeThreshold: 50,
		idleNudgeTimeoutSeconds: 1,
		idleTimeoutSeconds: 1,
		maxConsecutiveTimeoutRetries: 2,
		maxIterations: 10,
		model: 'glm-5.3',
		noClean: false,
		noWorkBackoffMs: 0,
		preflightDoctor: false,
		quitOnAbort: 0,
		rateLimitBackoffSeconds: 300,
		rateLimitBufferSeconds: 60,
		reasoningEffort: 'low',
		timeoutSeconds: 3600,
		web: defaultWebConfig,
	};

	test('refuses a root that does not contain the project directory', () => {
		const argv = [
			'--project-dir',
			'/apps/aidd/data/x',
			'--cli',
			'native',
			'--tools-root',
			'/other',
		];
		expect(() => resolveRunPlan(parseArgs(argv), config)).toThrow(/does not contain/);
	});

	test('hands a containing root to the native backend, and none otherwise', () => {
		const wide = [
			'--project-dir',
			'/apps/aidd/data/x',
			'--cli',
			'native',
			'--tools-root',
			'/apps',
		];
		const plan = resolveRunPlan(parseArgs(wide), config);
		expect(buildPromptInput(plan, 'text').workspaceRoot).toBe(plan.workspaceRoot);
		expect(plan.workspaceRoot).toBeDefined();
		const own = resolveRunPlan(parseArgs(wide.slice(0, 4)), config);
		expect(buildPromptInput(own, 'text').workspaceRoot).toBeUndefined();
	});
});
