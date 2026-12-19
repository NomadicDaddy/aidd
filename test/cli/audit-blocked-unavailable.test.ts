import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { evaluateAuditReportFreshness } from 'aidd-shared/metadata/audit-freshness';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { unavailableMarker } from 'aidd-shared/modes/audit-shared';
import { createModeHandler } from '../../cli/src/modes/factory.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { compilePrompt } from '../../cli/src/prompts/compile.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempRoot } from '../_helpers/temp.ts';

// remediation-20261127-blocked-audit-ends-with-no-result-and-retries: on spernakit,
// WEB_DESIGN_GUIDELINES could not reach its app at http://localhost:3330 four times. Each time the
// prompt told the agent to describe the blocker and omit AIDD_RESULT, so aidd recorded an audit
// that produced nothing and paid for a retry that could not succeed.
const repoRoot = join(import.meta.dir, '..', '..');
const rootDir = join(testTempRoot, 'audit-blocked-unavailable');
const config: ResolvedConfig = {
	cli: 'native',
	reasoningEffort: 'low',
	maxConsecutiveTimeoutRetries: 2,
	maxIterations: 10,
	timeoutSeconds: 3600,
	preflightDoctor: false,
	idleTimeoutSeconds: 900,
	idleNudgeTimeoutSeconds: 600,
	dirtyTreeThreshold: 50,
	noWorkBackoffMs: 0,
	noClean: false,
	quitOnAbort: 0,
	rateLimitBufferSeconds: 60,
	rateLimitBackoffSeconds: 300,
	web: defaultWebConfig,
};

const APP_DOWN =
	'WEB_DESIGN_GUIDELINES browser checks need the app at http://localhost:3330, which refused the connection.';

async function makeProject(name: string): Promise<{ projectDir: string; store: FileAiddStore }> {
	const projectDir = join(rootDir, name);
	await mkdir(join(projectDir, '.aidd', 'features'), { recursive: true });
	return { projectDir, store: new FileAiddStore(projectDir) };
}

function plan(projectDir: string, args: string[]) {
	return resolveRunPlan(
		parseArgs(['--project-dir', projectDir, '--cli', 'native', ...args]),
		config,
	);
}

afterEach(async () => {
	await removeTempTree(rootDir);
});

describe('an audit blocked from a check it requires', () => {
	test('the compiled audit prompt asks for the could-not-run result, never for no result', async () => {
		const auditPlan = plan('.', ['--audit', 'WEB_DESIGN_GUIDELINES']).prompt;
		const { text } = await compilePrompt(auditPlan, { rootDir: repoRoot });

		expect(text).toContain(
			'end with the could-not-run `AIDD_RESULT` the result contract below describes',
		);
		expect(text).toContain(
			'a check you cannot run (such as an app address that does not respond)',
		);
		expect(text).toContain(
			'a check the audit requires must test an app address that does not respond',
		);
		expect(text).toContain('"auditStatus":"unavailable"');
		expect(text).not.toContain('do not emit `AIDD_RESULT`');
		expect(text).not.toContain('instead of emitting `AIDD_RESULT`');
		// "below" holds: both instructions come before the contract they point at.
		const contract = text.indexOf('COULD-NOT-RUN');
		expect(text.indexOf('AUDIT MODE ADJUSTMENT')).toBeLessThan(contract);
		expect(text.indexOf('a check you cannot run')).toBeLessThan(contract);
	});

	test('ends unavailable with its reason, is not retried, and the next audit goes on', async () => {
		const { projectDir, store } = await makeProject('app-down');
		const context = { projectDir, store };
		const mode = createModeHandler(
			plan(projectDir, ['--audit', 'WEB_DESIGN_GUIDELINES,SECURITY']),
		);
		const work = await mode.selectWork(context);
		expect(work.id).toBe('WEB_DESIGN_GUIDELINES');

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
			structuredResult: {
				auditFindings: [],
				auditName: 'WEB_DESIGN_GUIDELINES',
				auditStatus: 'unavailable',
				unavailableReason: APP_DOWN,
			},
		});

		expect(result.artifacts).toMatchObject({
			completedAudits: [],
			missingAudits: [],
			remainingAudits: ['SECURITY'],
			unavailableAudits: [{ auditName: 'WEB_DESIGN_GUIDELINES', reason: APP_DOWN }],
		});
		expect(result.summary).toStartWith(
			`audit WEB_DESIGN_GUIDELINES could not run (${APP_DOWN})`,
		);
		expect((await mode.selectWork(context)).id).toBe('SECURITY');

		// Stale: its marked report is never evidence that the audit ran.
		const [reportName] = await store.listAuditReports();
		expect(await store.readAuditReport(reportName ?? '')).toContain(unavailableMarker);
		const freshness = await evaluateAuditReportFreshness(projectDir, 'WEB_DESIGN_GUIDELINES', {
			excludedReportMarkers: [unavailableMarker],
		});
		expect(freshness.status).toBe('missing');
	});

	test('an audit that ends with neither a report nor a result is still missing, and retried', async () => {
		const { projectDir, store } = await makeProject('no-output');
		const context = { projectDir, store };
		const mode = createModeHandler(
			plan(projectDir, ['--audit', 'WEB_DESIGN_GUIDELINES,SECURITY']),
		);
		const work = await mode.selectWork(context);

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: 'The WEB_DESIGN_GUIDELINES audit is blocked.',
			selectedWork: work,
		});

		expect(result.complete).toBe(false);
		expect(result.summary).toStartWith(
			'audit WEB_DESIGN_GUIDELINES did not complete (no AIDD_RESULT structured output emitted)',
		);
		expect(result.artifacts).toMatchObject({
			missingAudits: ['WEB_DESIGN_GUIDELINES'],
			unavailableAudits: [],
		});
		expect(await store.listAuditReports()).toEqual([]);
		expect((await mode.selectWork(context)).id).toBe('WEB_DESIGN_GUIDELINES');
	});
});
