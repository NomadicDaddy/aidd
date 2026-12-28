import { afterEach, describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { recoverStaleAuditArtifacts } from '../../backend/src/services/run/staleAuditRecovery.ts';
import { createModeHandler } from '../../cli/src/modes/factory.ts';
import { pendingAuditNames } from '../../cli/src/modes/audit-selection.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { compilePrompt } from '../../cli/src/prompts/compile.ts';
import { parseArgs } from '../../shared/src/args/index.ts';
import { resolveMergedConfig } from '../../shared/src/config.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { createCliActiveRunRecord } from '../../shared/src/metadata/active-runs.ts';
import { notApplicableMarker } from '../../shared/src/metadata/audit-freshness/not-applicable.ts';
import { evaluateAuditReportFreshness } from '../../shared/src/metadata/audit-freshness.ts';
import { FileAiddStore } from '../../shared/src/metadata/store.ts';
import {
	auditApplicabilityRule,
	conditionalAudits,
} from '../../shared/src/modes/audit-applicability.ts';
import { persistAuditReports } from '../../shared/src/modes/audit-persist.ts';
import { simulationMarker, unavailableMarker } from '../../shared/src/modes/audit-shared.ts';
import { testTempRoot } from '../_helpers/temp.ts';

const rootDir = join(testTempRoot, 'audit-not-applicable');
const reason = 'No proposal awaits a decision: the launch named none.';
const excludedReportMarkers = [simulationMarker, unavailableMarker];

afterEach(async () => {
	await removeTempTree(rootDir);
});

function answer(auditName: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		auditFindings: [],
		auditName,
		auditStatus: 'not_applicable',
		notApplicableReason: reason,
		...extra,
	};
}

async function persist(name: string, auditName: string, structured: Record<string, unknown>) {
	const projectDir = join(rootDir, name);
	const store = new FileAiddStore(projectDir);
	const result = await persistAuditReports({
		projectDir,
		selectedAudits: [auditName],
		simulated: false,
		store,
		structured,
	});
	const reports = await store.listAuditReports();
	const report = reports[0] === undefined ? undefined : await store.readAuditReport(reports[0]);
	return { projectDir, report, result, store };
}

function plan(projectDir: string, args: string[]) {
	return resolveRunPlan(
		parseArgs(['--project-dir', projectDir, '--cli', 'native', ...args]),
		resolveMergedConfig({}),
	);
}

function daysFromNow(days: number): Date {
	return new Date(Date.now() + days * 86_400_000);
}

describe('which audits are conditional', () => {
	test('is declared by the shipped definition, and most audits always apply', async () => {
		const files = await readdir('audits');
		const catalog = files.map((file) => file.replace(/\.md$/, '')).sort();
		// Every audit that may answer "not applicable", so none gains or loses its rule unnoticed.
		expect(Object.fromEntries(await conditionalAudits(catalog))).toEqual({
			AI: 'codebase',
			CONVEX: 'codebase',
			FEASIBILITY: 'proposal',
			MOBILE: 'codebase',
			UI_PARITY: 'codebase',
		});
		expect(await auditApplicabilityRule('../audits/AI')).toBeUndefined();
	});
});

describe('a not-applicable answer', () => {
	test('is recorded with its reason, apart from evidence and from could-not-run', async () => {
		const { report, result } = await persist('recorded', 'FEASIBILITY', answer('FEASIBILITY'));

		expect(result.notApplicableAudits).toEqual([{ auditName: 'FEASIBILITY', reason }]);
		expect(result.completedAudits).toEqual([]);
		expect(result.unavailableAudits).toEqual([]);
		expect(report).toContain(notApplicableMarker('proposal'));
		expect(report).toContain(`> **Audit not applicable:** ${reason}`);
		expect(report).not.toContain(unavailableMarker);
	});

	test('is refused from an audit that always applies, which stays unperformed', async () => {
		const { projectDir, report, result } = await persist(
			'unconditional',
			'SECURITY',
			answer('SECURITY'),
		);

		expect(result.notApplicableAudits).toEqual([]);
		expect(result.invalid).toEqual([
			{
				auditName: 'SECURITY',
				reason: 'invalid not-applicable result: its definition declares no applicability rule',
			},
		]);
		expect(report).toBeUndefined();
		const freshness = await evaluateAuditReportFreshness(projectDir, 'SECURITY');
		expect(freshness.status).toBe('missing');
	});

	test('is refused without a reason, or with findings', async () => {
		const noReason = await persist(
			'no-reason',
			'FEASIBILITY',
			answer('FEASIBILITY', { notApplicableReason: ' ' }),
		);
		expect(noReason.result.invalid[0]?.reason).toContain('notApplicableReason is required');
		const findings = await persist(
			'findings',
			'FEASIBILITY',
			answer('FEASIBILITY', { auditFindings: [{ title: 'x' }] }),
		);
		expect(findings.result.invalid[0]?.reason).toContain('cannot carry findings');
	});

	test('never covers for a check that could not run', async () => {
		const unavailable = await persist('unavailable', 'FEASIBILITY', {
			auditName: 'FEASIBILITY',
			auditStatus: 'unavailable',
			notApplicableReason: reason,
			unavailableReason: 'The proposal file could not be read.',
		});
		expect(unavailable.result.notApplicableAudits).toEqual([]);
		expect(unavailable.result.unavailableAudits).toHaveLength(1);

		const skipped = await persist(
			'skipped',
			'AI',
			answer('AI', { reportMarkdown: '**Status:** SKIPPED / data-unavailable\n' }),
		);
		expect(skipped.result.notApplicableAudits).toEqual([]);
		expect(skipped.result.unavailableAudits).toHaveLength(1);
		const freshness = await evaluateAuditReportFreshness(skipped.projectDir, 'AI', {
			excludedReportMarkers,
		});
		expect(freshness.status).toBe('missing');
	});

	test('gives way to a same-day could-not-run result, but never replaces real evidence', async () => {
		const { projectDir, store } = await persist('same-day', 'AI', answer('AI'));
		const input = { projectDir, selectedAudits: ['AI'], simulated: false, store };
		await persistAuditReports({
			...input,
			structured: {
				auditName: 'AI',
				auditStatus: 'unavailable',
				unavailableReason: 'The source tree could not be read.',
			},
		});
		const [name = ''] = await store.listAuditReports();
		expect(await store.readAuditReport(name)).toContain(unavailableMarker);

		await store.writeAuditReport('AI', '# AI real report');
		const result = await persistAuditReports({ ...input, structured: answer('AI') });
		expect(result.notApplicableAudits[0]?.keptReport).toContain('AI-');
		expect(await store.readAuditReport(name)).toContain('# AI real report');
	});
});

describe('how long the answer stands', () => {
	test('a proposal audit stays not applicable, however old the answer', async () => {
		const { projectDir } = await persist('proposal', 'FEASIBILITY', answer('FEASIBILITY'));
		const freshness = await evaluateAuditReportFreshness(projectDir, 'FEASIBILITY', {
			excludedReportMarkers,
			now: daysFromNow(400),
		});
		expect(freshness.status).toBe('not_applicable');
		expect(freshness.staleReasons).toEqual([]);
	});

	test('a codebase audit is asked again once the answer is old', async () => {
		const { projectDir } = await persist('codebase', 'AI', answer('AI'));
		const current = await evaluateAuditReportFreshness(projectDir, 'AI', {
			excludedReportMarkers,
		});
		expect(current.status).toBe('not_applicable');
		const old = await evaluateAuditReportFreshness(projectDir, 'AI', {
			excludedReportMarkers,
			now: daysFromNow(31),
		});
		expect(old.status).toBe('stale');
		expect(old.staleReasons).toEqual(['age']);
	});

	for (const name of ['FEASIBILITY', 'UI_PARITY', 'CONVEX', 'MOBILE']) {
		test(`--audit-all leaves out ${name}, and a launch naming it runs it`, async () => {
			const { projectDir, store } = await persist('select', name, answer(name));
			const context = { projectDir, store };

			const all = plan(projectDir, ['--audit-all']);
			expect(await pendingAuditNames(all, context, [name, 'SECURITY'], new Set())).toEqual([
				'SECURITY',
			]);
			const named = plan(projectDir, ['--audit', name]);
			expect(await pendingAuditNames(named, context, [name], new Set())).toEqual([name]);
		});
	}

	test('a parity reference that cannot be read could not run, and the audit is still owed', async () => {
		const { projectDir, result, store } = await persist('unreadable', 'UI_PARITY', {
			auditFindings: [],
			auditName: 'UI_PARITY',
			auditStatus: 'unavailable',
			unavailableReason: 'The configured reference folder does not exist.',
		});
		expect(result.notApplicableAudits).toEqual([]);
		expect(result.unavailableAudits).toHaveLength(1);
		const all = plan(projectDir, ['--audit-all']);
		expect(
			await pendingAuditNames(all, { projectDir, store }, ['UI_PARITY'], new Set()),
		).toEqual(['UI_PARITY']);
	});
});

describe('what a run says about it', () => {
	test('the summary names it as not applicable, and the run ends clean', async () => {
		const projectDir = join(rootDir, 'summary');
		const context = { projectDir, store: new FileAiddStore(projectDir) };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'FEASIBILITY']));
		const work = await mode.selectWork(context);

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			selectedWork: work,
			structuredResult: answer('FEASIBILITY'),
			transcript: '',
		});

		expect(result.complete).toBe(true);
		expect(result.unsuccessfulEnding).toBeUndefined();
		expect(result.summary).toStartWith(`audit FEASIBILITY not applicable (${reason})`);
		expect(result.summary).toContain('not applicable: FEASIBILITY');
		expect(result.summary).not.toContain('could not run');
		expect(result.artifacts).toMatchObject({
			auditFindings: {},
			missingAudits: [],
			notApplicableAudits: [{ auditName: 'FEASIBILITY', reason }],
			remainingAudits: [],
			unavailableAudits: [],
		});
	});

	test('a result recovered from a dead run is recorded the same way', async () => {
		const projectDir = join(rootDir, 'recovered');
		const recovered = await recoverStaleAuditArtifacts(
			createCliActiveRunRecord({
				backend: 'codex',
				commandArgs: ['--audit', 'FEASIBILITY'],
				id: 'not-applicable-test',
				logPath: null,
				mode: 'audit',
				model: 'test',
				projectDir,
				provider: undefined,
				reasoningEffort: 'low',
				source: 'cli',
			}),
			{ result: answer('FEASIBILITY') },
		);
		expect(recovered?.completedAudits).toEqual([]);
		expect(recovered?.note).toContain('not applicable: FEASIBILITY');
	});

	test('only a conditional audit is offered the answer', async () => {
		const feasibility = await promptFor('FEASIBILITY');
		expect(feasibility).toContain('"auditName":"FEASIBILITY","auditStatus":"not_applicable"');
		expect(feasibility).toContain('until a launch asks for this audit by name');
		expect(await promptFor('AI')).toContain('until the code has changed enough');
		expect(await promptFor('SECURITY')).not.toContain('not_applicable');
	});
});

async function promptFor(auditName: string): Promise<string> {
	const compiled = await compilePrompt(plan(rootDir, ['--audit', auditName]).prompt, {
		rootDir: process.cwd(),
	});
	return compiled.text;
}
