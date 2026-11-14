import { FileAiddStore } from 'aidd-shared/metadata/store';
import { parseArgs } from 'aidd-shared/args/index';
import {
	clearGitHistoryCache,
	evaluateAuditReportFreshness,
	parseAuditReportMetadata,
} from 'aidd-shared/metadata/audit-freshness';
import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	prepareWorktreeRun,
	worktreeOrchestratorDeps,
} from '../../cli/src/orchestrator/run/worktree-run-setup.ts';
import { runOrchestrator } from '../../cli/src/orchestrator/orchestrator.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import {
	FakeBackend,
	gitHeavyPlan,
	rootDir,
	saturatedSuiteTestTimeoutMs,
} from './_helpers/orchestrator-fixture.ts';
import { createAuditWorktreeFixtures, auditGit as git } from './_helpers/audit-worktree-fixture.ts';

const { cleanup, fixture } = createAuditWorktreeFixtures();
afterEach(cleanup);

test('audit edits and restores in a default worktree while the live source stays unchanged', async () => {
	const { plan, root } = await fixture();
	const initialHead = git(root, 'rev-parse', 'HEAD');
	await writeFile(join(root, 'source.txt'), 'operator work\n');
	const context = await prepareWorktreeRun({
		launcherManaged: false,
		plan,
		requested: false,
		runId: 'restore',
		webDataDir: join(root, 'data'),
	});
	expect(context).not.toBeNull();
	const checkout = plan.worktree!.dir;
	expect((await readFile(join(checkout, 'source.txt'), 'utf8')).trim()).toBe('original');
	expect(await readFile(join(checkout, '.aidd', 'spec.md'), 'utf8')).toContain(
		'Synthetic fixture',
	);
	await writeFile(join(checkout, 'source.txt'), 'probe mutation\n');
	expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('operator work\n');
	await writeFile(join(checkout, 'source.txt'), 'original\n');
	const deps = worktreeOrchestratorDeps(plan, context!, new FileAiddStore(root), async () => {
		throw new Error('an audit must never resolve a source merge');
	});
	const result = await deps.finalizeWorktree!(0);
	expect(result.overrideExitCode).toBeUndefined();
	expect(result.mergeStatus).toBe('discarded');
	expect(existsSync(checkout)).toBe(false);
	expect(git(root, 'rev-parse', 'HEAD')).toBe(initialHead);
	expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('operator work\n');
});

test('an audit source commit is discarded and its tracked path is an integrity violation', async () => {
	const { plan, root } = await fixture();
	const initialHead = git(root, 'rev-parse', 'HEAD');
	const context = await prepareWorktreeRun({
		launcherManaged: false,
		plan,
		requested: false,
		runId: 'violation',
		webDataDir: join(root, 'data'),
	});
	const checkout = plan.worktree!.dir;
	await writeFile(join(checkout, 'source.txt'), 'unapproved source\n');
	git(checkout, 'add', 'source.txt');
	git(checkout, 'commit', '-m', 'audit must not merge this');
	const deps = worktreeOrchestratorDeps(plan, context!, new FileAiddStore(root), async () => {
		throw new Error('an audit must never merge');
	});
	const result = await deps.finalizeWorktree!(0);
	expect(result.auditIntegrity?.paths).toEqual(['source.txt']);
	expect(result.overrideExitCode).toBe(orchestratorExitCodes.writeAllowlistViolation);
	expect(existsSync(checkout)).toBe(false);
	expect(git(root, 'rev-parse', 'HEAD')).toBe(initialHead);
	expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('original\n');
});

test('default audit isolation refuses an unborn repository', async () => {
	const { plan, root } = await fixture(false);
	await expect(
		prepareWorktreeRun({
			launcherManaged: false,
			plan,
			requested: false,
			runId: 'unborn',
			webDataDir: join(root, 'data'),
		}),
	).rejects.toThrow('Audit isolation requires a committed Git HEAD');
	expect(plan.worktree).toBeUndefined();
});

test.each([false, true])(
	'isolated audit persists accepted results and records source violation=%s',
	async (violation) => {
		const { root } = await fixture();
		const initialHead = git(root, 'rev-parse', 'HEAD');
		const store = new FileAiddStore(root);
		await store.writeRoadmap({ features: {}, milestones: {} });
		const plan = gitHeavyPlan(root, ['--audit', 'SECURITY']);
		const context = await prepareWorktreeRun({
			launcherManaged: false,
			plan,
			requested: false,
			runId: `result-${violation}`,
			webDataDir: join(root, 'data'),
		});
		const checkout = plan.worktree!.dir;
		const backend = new FakeBackend(
			[
				{
					type: 'assistant_text',
					chunk: `AIDD_RESULT: ${JSON.stringify({
						auditName: 'SECURITY',
						auditFindings: [
							{
								affectedFiles: ['source.txt'],
								description: 'Verified: source.txt:1 - synthetic guard is missing.',
								id: 'audit-security-isolation-test',
								severity: 'Low',
								spec: 'Add the missing guard and a regression check.',
								title: 'Synthetic missing guard',
							},
						],
						reportMarkdown: '# SECURITY Audit Report\n\nOne synthetic finding.',
					})}\n`,
				},
				{ type: 'done', exitCode: 0, filesModified: [] },
			],
			async (_call, input) => {
				expect(input.cwd).toBe(checkout);
				await writeFile(join(input.cwd, 'source.txt'), 'temporary audit probe\n');
				expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('original\n');
				if (!violation) await writeFile(join(input.cwd, 'source.txt'), 'original\n');
				// Agent-written metadata is untrusted; only its accepted result may cross back.
				await new FileAiddStore(checkout).writeFeature({
					id: 'injected',
					title: 'Do not copy',
					status: 'backlog',
					passes: false,
				});
				const forgedIterations = join(checkout, '.aidd', 'iterations');
				await mkdir(forgedIterations, { recursive: true });
				await writeFile(join(forgedIterations, '001.log'), 'forged agent log');
				await writeFile(join(forgedIterations, '001.json'), '{}');
			},
		);
		const code = await runOrchestrator(plan, {
			backend,
			rootDir,
			store,
			...worktreeOrchestratorDeps(plan, context!, store, async () => {
				throw new Error('audit merge forbidden');
			}),
		});
		expect(code).toBe(violation ? orchestratorExitCodes.writeAllowlistViolation : 0);
		expect(backend.calls).toBe(1);
		expect(existsSync(checkout)).toBe(false);
		expect(git(root, 'rev-parse', 'HEAD')).toBe(initialHead);
		expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('original\n');
		expect(
			(await store.listFeatures({ includeAudit: true })).map((feature) => feature.id),
		).toEqual(['audit-security-isolation-test']);
		expect((await store.readFindingEvents()).map((event) => event.event)).toEqual(['emitted']);
		expect((await store.readRoadmap()).features).toHaveProperty(
			'audit-security-isolation-test',
		);
		const reports = await store.listAuditReports();
		expect(reports).toHaveLength(1);
		expect(await store.readAuditReport(reports[0]!)).toContain('One synthetic finding');
		const records = (await readFile(join(root, '.aidd', 'runs.jsonl'), 'utf8'))
			.trim()
			.split(/\r?\n/);
		expect(records).toHaveLength(1);
		const record = JSON.parse(records[0]!) as {
			exitCode: number;
			stopReason: string;
			summary: string;
		};
		expect(record.exitCode).toBe(code);
		if (violation) {
			expect(record.stopReason).toBe('exit_error');
			expect(record.summary).toContain('[audit-integrity-violation]');
			expect(record.summary).toContain('source.txt');
		}
		expect(
			(await readdir(join(root, '.aidd', 'iterations'))).filter((name) =>
				name.endsWith('.json'),
			),
		).toHaveLength(1);
	},
	saturatedSuiteTestTimeoutMs,
);

test(
	'the explicit live-tree audit opt-out warns at startup and in the canonical run record',
	async () => {
		const { root } = await fixture();
		const plan = gitHeavyPlan(root, ['--audit', 'SECURITY', '--audit-live-tree']);
		expect(plan.audit?.liveTree).toBe(true);
		const warning = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(
				await prepareWorktreeRun({
					launcherManaged: false,
					plan,
					requested: false,
					runId: 'live',
				}),
			).toBeNull();
			expect(warning).toHaveBeenCalledWith(expect.stringContaining('[audit-live-tree]'));
		} finally {
			warning.mockRestore();
		}
		const backend = new FakeBackend([
			{
				type: 'assistant_text',
				chunk: `AIDD_RESULT: ${JSON.stringify({ auditName: 'SECURITY', auditFindings: [], noFindingsJustification: 'Inspected source.txt with rg for unchecked input and found no runtime authentication or request surface.', reportMarkdown: '# SECURITY Audit Report' })}\n`,
			},
			{ type: 'done', exitCode: 0, filesModified: [] },
		]);
		expect(
			await runOrchestrator(plan, { backend, rootDir, store: new FileAiddStore(root) }),
		).toBe(0);
		expect(backend.inputs[0]?.cwd).toBe(root);
		const ledger = await readFile(join(root, '.aidd', 'runs.jsonl'), 'utf8');
		expect(ledger).toContain('[audit-live-tree]');
	},
	saturatedSuiteTestTimeoutMs,
);

test('the audit live-tree flag rejects non-audit and contradictory worktree requests', () => {
	expect(() => parseArgs(['--audit-live-tree'])).toThrow('requires an audit run');
	expect(() => parseArgs(['--audit', 'SECURITY', '--audit-live-tree', '--worktree'])).toThrow(
		'cannot be combined',
	);
});

test('audit finalization retains its checkout when tracked-file inspection fails', async () => {
	const { plan, root } = await fixture();
	const context = await prepareWorktreeRun({
		launcherManaged: false,
		plan,
		requested: false,
		runId: 'bad-base',
		webDataDir: join(root, 'data'),
	});
	const worktree = plan.worktree!;
	const originalBase = worktree.baseSha;
	worktree.baseSha = 'missing-audit-base-commit';
	try {
		const result = await worktreeOrchestratorDeps(
			plan,
			context!,
			new FileAiddStore(root),
			async () => false,
		).finalizeWorktree!(0);
		expect(result.overrideExitCode).toBe(orchestratorExitCodes.writeAllowlistViolation);
		expect(result.auditIntegrity?.error).toContain('tracked-file diff unavailable');
		expect(existsSync(worktree.dir)).toBe(true);
		expect(await readFile(join(root, 'source.txt'), 'utf8')).toBe('original\n');
	} finally {
		worktree.baseSha = originalBase;
		await removeRunWorktree(root, worktree);
	}
});

test(
	'the report names the revision the isolated audit inspected, not the main that moved on',
	async () => {
		clearGitHistoryCache();
		const { root } = await fixture();
		const inspectedHead = git(root, 'rev-parse', 'HEAD');
		const store = new FileAiddStore(root);
		await store.writeRoadmap({ features: {}, milestones: {} });
		const plan = gitHeavyPlan(root, ['--audit', 'SECURITY']);
		const context = await prepareWorktreeRun({
			launcherManaged: false,
			plan,
			requested: false,
			runId: 'provenance',
			webDataDir: join(root, 'data'),
		});
		const checkout = plan.worktree!.dir;

		// Main legitimately advances after the checkout was fixed, before the report is written.
		await writeFile(join(root, 'source.txt'), 'operator work on main\n');
		git(root, 'add', 'source.txt');
		git(root, 'commit', '-m', 'feat: operator work');
		const advancedHead = git(root, 'rev-parse', 'HEAD');
		expect(advancedHead).not.toBe(inspectedHead);

		const backend = new FakeBackend(
			[
				{
					type: 'assistant_text',
					chunk: `AIDD_RESULT: ${JSON.stringify({
						auditName: 'SECURITY',
						auditFindings: [
							{
								affectedFiles: ['source.txt'],
								description: 'Verified: source.txt:1 - synthetic guard is missing.',
								id: 'audit-security-provenance',
								severity: 'Low',
								spec: 'Add the missing guard.',
								title: 'Synthetic missing guard',
							},
						],
						reportMarkdown: '# SECURITY Audit Report\n\nOne synthetic finding.',
					})}\n`,
				},
				{ type: 'done', exitCode: 0, filesModified: [] },
			],
			async (_call, input) => {
				// The audit really inspected the fixed checkout, not the advanced main.
				expect(input.cwd).toBe(checkout);
			},
		);
		const code = await runOrchestrator(plan, {
			backend,
			rootDir,
			store,
			...worktreeOrchestratorDeps(plan, context!, store, async () => {
				throw new Error('audit merge forbidden');
			}),
		});
		expect(code).toBe(0);
		expect(existsSync(checkout)).toBe(false);

		// The report landed in the canonical store, and its pin is the inspected revision:
		// main's movement did not relabel the audited source.
		const [reportName] = await store.listAuditReports();
		const report = await store.readAuditReport(reportName!);
		expect(parseAuditReportMetadata(report)?.gitHead).toBe(inspectedHead);
		expect(parseAuditReportMetadata(report)?.gitHead).not.toBe(advancedHead);

		// The freshness basis starts at the inspected pin, so the main commit the audit never
		// saw counts against staleness instead of being skipped over.
		try {
			const freshness = await evaluateAuditReportFreshness(root, 'SECURITY');
			expect(freshness.changes?.codeCommits).toBe(1);
			expect(freshness.gitInspected).toBe(true);
		} finally {
			clearGitHistoryCache();
		}
	},
	saturatedSuiteTestTimeoutMs,
);

test(
	'a feature a concurrent writer completes during an audit is not credited, stamped or parked',
	async () => {
		const { root } = await fixture();
		const store = new FileAiddStore(root);
		await store.writeRoadmap({ features: {}, milestones: {} });
		const plan = gitHeavyPlan(root, ['--audit', 'SECURITY']);
		const context = await prepareWorktreeRun({
			launcherManaged: false,
			plan,
			requested: false,
			runId: 'concurrent-completion',
			webDataDir: join(root, 'data'),
		});
		const checkout = plan.worktree!.dir;

		// Two canonical root features a concurrent writer will complete mid-run: one already dated,
		// one the writer leaves without a completedAt for the stamp to fill in. Both start as open
		// work, so the iteration's before-snapshot sees them incomplete and the completions land
		// inside the run's window.
		const writeRootFeature = async (id: string, fields: Record<string, unknown>) => {
			const path = join(root, '.aidd', 'features', id, 'feature.json');
			await mkdir(join(path, '..'), { recursive: true });
			const body = `${JSON.stringify({ id, title: id, ...fields }, null, '\t')}\n`;
			await writeFile(path, body);
			return body;
		};
		await writeRootFeature('root-dated', { passes: false, status: 'backlog' });
		await writeRootFeature('root-undated', { passes: false, status: 'backlog' });
		let writerDatedBytes = '';
		let writerUndatedBytes = '';

		const backend = new FakeBackend(
			[
				{
					type: 'assistant_text',
					chunk: `AIDD_RESULT: ${JSON.stringify({
						auditName: 'SECURITY',
						auditFindings: [
							{
								affectedFiles: ['source.txt'],
								description: 'Verified: source.txt:1 - synthetic guard is missing.',
								id: 'audit-security-concurrent',
								severity: 'Low',
								spec: 'Add the missing guard.',
								title: 'Synthetic missing guard',
							},
						],
						reportMarkdown: '# SECURITY Audit Report\n\nOne synthetic finding.',
					})}\n`,
				},
				{ type: 'done', exitCode: 0, filesModified: [] },
			],
			async () => {
				// The concurrent writer lands while the audit is between selection and persistence,
				// and its exact bytes are what the records must still hold afterwards.
				writerDatedBytes = await writeRootFeature('root-dated', {
					completedAt: '2026-01-01T00:00:00.000Z',
					passes: true,
					status: 'completed',
				});
				writerUndatedBytes = await writeRootFeature('root-undated', {
					passes: true,
					status: 'completed',
				});
			},
		);
		const code = await runOrchestrator(plan, {
			backend,
			rootDir,
			store,
			...worktreeOrchestratorDeps(plan, context!, store, async () => {
				throw new Error('audit merge forbidden');
			}),
		});
		expect(code).toBe(0);
		expect(existsSync(checkout)).toBe(false);

		// The iteration attributes no completions: selectedFeatures is empty because an audit
		// selects no feature, and completedFeatures is empty because the completions observed
		// were a concurrent writer's.
		const iterationJson = await readFile(join(root, '.aidd', 'iterations', '001.json'), 'utf8');
		const iteration = JSON.parse(iterationJson) as {
			completedFeatures: string[];
			selectedFeatures: string[];
		};
		expect(iteration.completedFeatures).toEqual([]);
		expect(iteration.selectedFeatures).toEqual([]);

		// The writer's bytes are exactly as they left them: no stamp filled the missing
		// completedAt, nothing parked or rewrote either record.
		expect(
			await readFile(join(root, '.aidd', 'features', 'root-dated', 'feature.json'), 'utf8'),
		).toBe(writerDatedBytes);
		expect(
			await readFile(join(root, '.aidd', 'features', 'root-undated', 'feature.json'), 'utf8'),
		).toBe(writerUndatedBytes);

		// The audit's own evidence persisted as usual.
		const finding = await store.readFeature('audit-security-concurrent');
		expect(finding.auditSource).toBe('SECURITY');
		expect(await store.readAuditReport((await store.listAuditReports())[0]!)).toContain(
			'One synthetic finding',
		);
	},
	saturatedSuiteTestTimeoutMs,
);
