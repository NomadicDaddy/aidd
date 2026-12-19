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
		const contract = text.indexOf('COULD-NOT-RUN — when the audit');
		expect(text.indexOf('AUDIT MODE ADJUSTMENT')).toBeLessThan(contract);
		expect(text.indexOf('a check you cannot run')).toBeLessThan(contract);
	});

	test('the ordinary output instructions cover a completed audit, and a blocked one after partial work ends unavailable', async () => {
		const auditPlan = plan('.', ['--audit', 'WEB_DESIGN_GUIDELINES']).prompt;
		const { text } = await compilePrompt(auditPlan, { rootDir: repoRoot });

		// Findings, report markdown and a zero-findings justification are asked of a completed audit.
		expect(text).toContain(
			'for a completed audit, with structured findings and report markdown; for an audit blocked on a check it requires, the could-not-run result',
		);
		expect(text).not.toContain(
			'Finish by emitting the final `AIDD_RESULT` with structured findings and report markdown.',
		);
		expect(text).toContain(
			'**Generate audit report markdown inside `AIDD_RESULT`** for a completed audit',
		);
		expect(text).toContain(
			'For a completed audit, after assembling all findings and the report markdown:',
		);
		// The standalone zero-findings and report steps (findings-section.ts) carry the same scope.
		expect(text).toContain(
			'If this audit completed with no findings, your `AIDD_RESULT` must still carry a `noFindingsJustification`',
		);
		expect(text).toContain(
			'This does not apply to an audit blocked on a check it requires: that one ends with the could-not-run result, which needs no `noFindingsJustification`.',
		);
		expect(text).not.toContain('If this audit produced no findings');
		expect(text).toContain(
			'**For a completed audit, compose the audit report and return it in the `reportMarkdown` field',
		);
		expect(text).toContain(
			'For a completed audit, put the full audit report markdown in the `reportMarkdown` field',
		);
		expect(text).toContain(
			"EVIDENCE CONTRACT — a completed audit's result must prove the audit actually ran (a COULD-NOT-RUN result needs no `noFindingsJustification` or `reportMarkdown`)",
		);
		// Blocked after partial work still ends unavailable, with the check named and an optional report.
		expect(text).toContain(
			'or cannot be finished because a check it requires cannot run, even after other checks have run',
		);
		expect(text).toContain('for a blocked check, name the check and why it could not run');
		expect(text).toContain('A `reportMarkdown` is optional here');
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
