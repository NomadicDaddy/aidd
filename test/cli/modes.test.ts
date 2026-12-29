import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'aidd-shared/args/index';
import { defaultWebConfig, type ResolvedConfig } from 'aidd-shared/config';
import { evaluateAuditReportFreshness } from 'aidd-shared/metadata/audit-freshness';
import {
	featureDependencyTopologySchema,
	featureNeighborhoodSchema,
} from 'aidd-shared/metadata/features';
import { FileAiddStore } from 'aidd-shared/metadata/store';
import { unavailableMarker } from 'aidd-shared/modes/audit-shared';
import { hasParkedWorkMarker, parkedWorkMarker } from 'aidd-shared/runs/outcome';
import { createModeHandler } from '../../cli/src/modes/factory.ts';
import { detectBlockedVerificationAdmission } from '../../cli/src/modes/coding/verification.ts';
import {
	findingValidationReasons,
	hasMeaningfulNoFindingsJustification,
} from '../../shared/src/modes/audit-parsing.ts';
import { rejectedAuditReportsNote } from '../../cli/src/orchestrator/run/carryover-notes.ts';
import { resolveRunPlan } from '../../cli/src/plan/resolve.ts';
import { initializeGitProject } from './_helpers/orchestrator-fixture.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempRoot } from '../_helpers/temp.ts';

const rootDir = join(testTempRoot, 'mode-tests');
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

async function makeProject(name: string): Promise<{ projectDir: string; store: FileAiddStore }> {
	const projectDir = join(rootDir, name);
	await mkdir(join(projectDir, '.aidd', 'features'), { recursive: true });
	return { projectDir, store: new FileAiddStore(projectDir) };
}

async function writeFullHardeningProfile(projectDir: string): Promise<void> {
	await writeFile(
		join(projectDir, '.aidd', 'project-profile.json'),
		`${JSON.stringify(
			{
				authMode: 'tenant_rbac',
				bucket: 'public_multi_tenant',
				criticality: 'business_critical',
				dataSensitivity: 'confidential',
				deployment: 'public_server',
				externalIntegrations: 'write_capable',
				source: 'explicit',
				updatedAt: '2026-05-16T00:00:00.000Z',
			},
			null,
			2,
		)}\n`,
	);
}

function plan(projectDir: string, args: string[] = []) {
	return resolveRunPlan(
		parseArgs(['--project-dir', projectDir, '--cli', 'native', ...args]),
		config,
	);
}

afterEach(async () => {
	await removeTempTree(rootDir);
});

describe('audit evidence validation', () => {
	test('requires substantive Verified evidence rather than a marker alone', () => {
		const baseFinding = {
			affectedFiles: ['src/routes.ts'],
			severity: 'High',
			spec: 'Add the missing guard.',
			title: 'Missing route guard',
		};

		expect(
			findingValidationReasons({
				auditFindings: [{ ...baseFinding, description: 'Verified:' }],
			}),
		).toContain('auditFindings[0]: description lacks a non-empty Verified: evidence line');
		expect(
			findingValidationReasons({
				auditFindings: [
					{
						...baseFinding,
						description: 'Verified: reviewed the implementation carefully',
					},
				],
			}),
		).toContain(
			'auditFindings[0]: Verified: evidence must cite path:line, a scoped search and its result, or a measured artifact and its value',
		);
	});

	test('accepts dotfile, ranged, and directory-qualified path citations', () => {
		const finding = {
			affectedFiles: ['.gitignore'],
			severity: 'High',
			spec: 'Restrict local reads of the credential file.',
			title: 'Secret readable by every local user',
		};

		for (const citation of [
			'.gitignore:28-30 ignores the file but does not restrict local reads.',
			'.env.example:4 documents the credential name.',
			'docker/Dockerfile:14 copies the secret into the image.',
			'src/routes.ts:12:5 lacks a guard.',
		]) {
			expect(
				findingValidationReasons({
					auditFindings: [{ ...finding, description: `Verified: ${citation}` }],
				}),
			).toEqual([]);
		}
	});

	test('a bare colon-number in prose is not a path citation', () => {
		expect(
			findingValidationReasons({
				auditFindings: [
					{
						affectedFiles: ['src/routes.ts'],
						description: 'Verified: the nightly job at 14:30 reproduces the fault.',
						severity: 'High',
						spec: 'Add the missing guard.',
						title: 'Missing route guard',
					},
				],
			}),
		).toContain(
			'auditFindings[0]: Verified: evidence must cite path:line, a scoped search and its result, or a measured artifact and its value',
		);
	});

	test('accepts a measured artifact and its value as evidence', () => {
		const finding = {
			affectedFiles: ['src/lib/archive-lock.ts'],
			severity: 'Medium',
			spec: 'Split the module below the cap.',
			title: 'Module approaching the line cap',
		};

		expect(
			findingValidationReasons({
				auditFindings: [
					{
						...finding,
						description:
							'Verified: measured src/lib/archive-lock.ts at 297 lines against the 300-line gate.',
					},
				],
			}),
		).toEqual([]);
		// A measurement verb without a value is still hand-waving.
		expect(
			findingValidationReasons({
				auditFindings: [
					{
						...finding,
						description:
							'Verified: measured src/lib/archive-lock.ts and it is too long.',
					},
				],
			}),
		).not.toEqual([]);
	});

	test('accepts path-line and scoped search evidence forms', () => {
		const finding = {
			affectedFiles: ['src/routes.ts'],
			severity: 'High',
			spec: 'Add the missing guard.',
			title: 'Missing route guard',
		};

		expect(
			findingValidationReasons({
				auditFindings: [
					{ ...finding, description: 'Verified: src/routes.ts:12 lacks a guard.' },
				],
			}),
		).toEqual([]);
		expect(
			findingValidationReasons({
				auditFindings: [
					{
						...finding,
						description:
							'Verified: rg searched cli/src/**/*.ts for the unsafe call and returned two matches.',
					},
				],
			}),
		).toEqual([]);
	});

	test('requires scope, inspection action, and outcome for a zero-finding report', () => {
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'Inspected src/routes.ts carefully for every relevant problem before completing this audit.',
			}),
		).toBe(false);
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'Ran rg for unvalidated handlers in src/routes.ts and confirmed every match has a schema.',
			}),
		).toBe(true);
	});

	test('an observed-existence outcome counts as an outcome', () => {
		// An inventory audit reports what is present rather than what matched a search;
		// the outcome vocabulary has to cover that or a complete report is rejected.
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'Inspected every fresh file under dist/, including dist/starsync.js, and scanned it for source-map and token markers. Only the expected CLI bundle and Windows executable exist.',
			}),
		).toBe(true);
	});

	test('synthesis across other audits counts as an inspection action', () => {
		// A synthesis audit reads other audits' output rather than the tree directly.
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'Synthesized the HYGIENE cycle, DEAD_CODE cleanup, and REORG near-cap modules recorded under .aidd/audits/ and confirmed every safety net is already present in its source finding.',
			}),
		).toBe(true);
	});

	test('still rejects a long justification that inspects nothing concrete', () => {
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'Considered the overall shape of the codebase at length and formed the view that everything here is in good order.',
			}),
		).toBe(false);
	});

	// Back-testing the three-whitelist form against justifications agents actually wrote
	// rejected 37% of them, three quarters on the inspection verb. These are the shapes that
	// regressed: a named command standing in for a path, and a bare tool name used as a verb.
	test('accepts a named command as the scope it inspected', () => {
		for (const justification of [
			'Ran bun run smoke:qc and observed typecheck, tests, build, and format:check all pass; nothing qualified for this audit.',
			'Grep for TODO, FIXME, and HACK over the active source returned no debt markers outside documented domain content.',
			'Knip reported zero unused exports and zero unreferenced files across the workspace, so no dead code qualified.',
		]) {
			expect(
				hasMeaningfulNoFindingsJustification({ noFindingsJustification: justification }),
			).toBe(true);
		}
	});

	test('accepts a well-known bare artifact as the scope it inspected', () => {
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'Inspected LICENSE, README, and tsconfig alongside the package manifests; every declared license is MIT and none conflict, so nothing qualified.',
			}),
		).toBe(true);
	});

	// The scope pattern matches any prose containing a slash, so `N/A` clears it. Corroboration
	// is what stops it: naming a scope with no stated action or result is not evidence.
	test('rejects a slash-bearing non-answer that names no action or result', () => {
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'N/A for this batch of work, since the area under review is outside the remit we were given here.',
			}),
		).toBe(false);
	});

	test('rejects a named scope with no action and no outcome', () => {
		expect(
			hasMeaningfulNoFindingsJustification({
				noFindingsJustification:
					'The relevant material lives in backend/src/routes and frontend/src/pages, which together make up the surface under review.',
			}),
		).toBe(false);
	});
});

describe('rejected audit report carryover note', () => {
	test('names each rejected audit with its reason and forbids inventing findings', () => {
		const note = rejectedAuditReportsNote([
			{
				auditName: 'REFACTOR',
				reason: 'invalid auditFindings: empty auditFindings requires a concrete noFindingsJustification',
			},
			{
				auditName: 'BUILD_OUTPUT',
				reason: 'invalid auditFindings: auditFindings[0]: missing spec',
			},
		]);

		expect(note).toContain('REFACTOR');
		expect(note).toContain('BUILD_OUTPUT');
		expect(note).toContain('missing spec');
		expect(note).toContain('2 audit report(s)');
		expect(note).toContain('Do not invent a finding');
	});

	test('elides a long rejection list rather than crowding out the assignment', () => {
		const note = rejectedAuditReportsNote(
			Array.from({ length: 11 }, (_, index) => ({
				auditName: `AUDIT_${String(index)}`,
				reason: 'invalid auditFindings: missing title',
			})),
		);

		expect(note).toContain('11 audit report(s)');
		expect(note).toContain('AUDIT_7');
		expect(note).not.toContain('AUDIT_9');
		expect(note).toContain('…and 3 more');
	});

	test('falls back to a placeholder when the rejected report had no auditName', () => {
		expect(rejectedAuditReportsNote([{ reason: 'missing auditName' }])).toContain(
			'unnamed report',
		);
	});
});

describe('mode handlers', () => {
	test('initializer stops at the blueprint boundary unless implementation was requested', async () => {
		for (const stopBeforeImplementation of [true, false]) {
			const { projectDir, store } = await makeProject(
				`initializer-boundary-${String(stopBeforeImplementation)}`,
			);
			await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
			await writeFile(join(projectDir, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
			await store.writeFeature({
				id: 'first-feature',
				passes: false,
				priority: 1,
				status: 'backlog',
			});
			await store.writeRoadmap({
				features: { 'first-feature': { milestone: 'MVP' } },
				milestones: { MVP: { priority: 1 } },
			});
			await initializeGitProject(projectDir);
			const runPlan = plan(
				projectDir,
				stopBeforeImplementation ? ['--stop-before-implementation'] : [],
			);
			runPlan.prompt.phase = 'initializer';
			runPlan.prompt.fragments = runPlan.prompt.fragments.map((fragment) =>
				fragment.kind === 'phase'
					? { id: 'initializer', kind: 'phase', path: 'prompts/initializer.md' }
					: fragment,
			);
			const mode = createModeHandler(runPlan);
			const result = await mode.processResult(
				{ projectDir, store },
				{
					events: [],
					exitCode: 0,
					filesModified: [],
					transcript: '',
				},
			);

			expect(result.complete).toBe(stopBeforeImplementation);
			expect(runPlan.prompt.phase).toBe(stopBeforeImplementation ? 'initializer' : 'coding');
		}
	});

	test('initializer does not cross the boundary for a partial blueprint', async () => {
		const { projectDir, store } = await makeProject('initializer-partial-blueprint');
		await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
		await writeFile(join(projectDir, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
		await store.writeFeature({
			id: 'first-feature',
			passes: false,
			priority: 1,
			status: 'backlog',
		});
		await initializeGitProject(projectDir);
		const runPlan = plan(projectDir, ['--stop-before-implementation']);
		runPlan.prompt.phase = 'initializer';
		const result = await createModeHandler(runPlan).processResult(
			{ projectDir, store },
			{ events: [], exitCode: 0, filesModified: [], transcript: '' },
		);

		expect(result.complete).toBe(false);
		expect(result.summary).toContain('roadmap.json must define an MVP milestone');
		expect(runPlan.prompt.phase).toBe('initializer');
	});

	test('initializer stops when the agent parks the blueprint on a decision', async () => {
		const { projectDir, store } = await makeProject('initializer-parked-blueprint');
		await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
		await writeFile(join(projectDir, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
		// The blocked-state procedure: the one record written so far is parked with the question.
		// The agent cannot answer it, so iterating again only re-records the same park.
		await store.writeFeature({
			blockingContext: {
				commands: [],
				outcomeStatus: 'waiting_approval',
				outputExcerpt: 'Spec fixes 11 feature IDs; initializer asks for 20.',
				parkedAt: '2026-09-11T19:26:12.454Z',
				reason: 'Blueprint decomposition requires product-owner decision',
			},
			id: 'first-feature',
			passes: false,
			priority: 1,
			status: 'waiting_approval',
		});
		await initializeGitProject(projectDir);
		const runPlan = plan(projectDir, ['--stop-before-implementation']);
		runPlan.prompt.phase = 'initializer';
		const result = await createModeHandler(runPlan).processResult(
			{ projectDir, store },
			{ events: [], exitCode: 0, filesModified: [], transcript: '' },
		);

		expect(result.complete).toBe(true);
		expect(result.summary).toContain('Blueprint decomposition requires product-owner decision');
		expect(hasParkedWorkMarker(result.summary)).toBe(true);
		expect(runPlan.prompt.phase).toBe('initializer');
	});

	test('initializer keeps iterating past post-MVP records that are not parked', async () => {
		const { projectDir, store } = await makeProject('initializer-unparked-waiting');
		await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
		await writeFile(join(projectDir, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
		await store.writeFeature({
			id: 'later-feature',
			passes: false,
			priority: 2,
			status: 'waiting_approval',
		});
		await initializeGitProject(projectDir);
		const runPlan = plan(projectDir, ['--stop-before-implementation']);
		runPlan.prompt.phase = 'initializer';
		const result = await createModeHandler(runPlan).processResult(
			{ projectDir, store },
			{ events: [], exitCode: 0, filesModified: [], transcript: '' },
		);

		expect(result.complete).toBe(false);
		expect(hasParkedWorkMarker(result.summary)).toBe(false);
	});

	test('onboarding completes at coding-ready without the blueprint gate', async () => {
		const { projectDir, store } = await makeProject('onboarding-completion');
		await writeFile(join(projectDir, '.aidd', 'spec.md'), '# Spec\n');
		await writeFile(join(projectDir, '.aidd', 'CHANGELOG.md'), '# Changelog\n');
		// Onboarding files features as waiting_approval with no MVP-backlog roadmap, a shape that
		// by design cannot satisfy the from-idea persisted-blueprint gate. It must still complete
		// once the project detects as coding — not wedge, loop, or emit a blueprint-readiness reason.
		await store.writeFeature({
			id: 'existing-feature',
			passes: false,
			priority: 1,
			status: 'waiting_approval',
		});
		const runPlan = plan(projectDir, []);
		runPlan.prompt.phase = 'onboarding';
		const result = await createModeHandler(runPlan).processResult(
			{ projectDir, store },
			{ events: [], exitCode: 0, filesModified: [], transcript: '' },
		);

		expect(result.complete).toBe(true);
		expect(result.summary).toContain('project is ready for coding');
		expect(runPlan.prompt.phase).toBe('onboarding');
	});

	test('coding mode preselects the highest-priority claimable feature', async () => {
		const { projectDir, store } = await makeProject('coding-selection');
		await store.writeFeature({
			id: 'feature-later',
			status: 'backlog',
			passes: false,
			priority: 4,
		});
		await store.writeFeature({
			id: 'feature-current',
			title: 'Current',
			status: 'in_progress',
			passes: false,
			priority: 9,
		});

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });
		expect(work.kind).toBe('feature');
		expect(work.id).toBe('feature-current');
		expect(work.description).toBe('Current');
	});

	test('coding mode auto-creates a single-milestone roadmap when none exists', async () => {
		const { projectDir, store } = await makeProject('coding-roadmap-autocreate');
		await store.writeFeature({
			id: 'feature-base',
			status: 'backlog',
			passes: false,
			priority: 2,
		});
		await store.writeFeature({
			id: 'feature-dependent',
			status: 'backlog',
			passes: false,
			priority: 1,
			dependencies: ['feature-base'],
		});

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });
		// A roadmap-less project is gated rather than skipped: only the
		// dependency-satisfied feature is eligible...
		expect(work.kind).toBe('feature');
		expect(work.id).toBe('feature-base');
		// ...and a roadmap.json was synthesized so every later run reads a real gate.
		const roadmap = await store.readRoadmap();
		expect(Object.keys(roadmap.milestones)).toEqual(['v1.0']);
		expect(roadmap.features['feature-base']?.milestone).toBe('v1.0');
		expect(roadmap.features['feature-dependent']).toEqual({
			milestone: 'v1.0',
			dependencies: ['feature-base'],
		});
	});

	test('directive mode runs its prompt without claiming a backlog feature', async () => {
		const { projectDir, store } = await makeProject('directive-no-claim');
		await store.writeFeature({
			id: 'feature-claimable',
			title: 'Claimable',
			status: 'backlog',
			passes: false,
			priority: 9,
		});

		const directivePlan = plan(projectDir, [
			'--directive',
			'--prompt',
			'review audit findings',
		]);
		expect(directivePlan.mode).toBe('directive');
		const work = await createModeHandler(directivePlan).selectWork({ projectDir, store });
		// `generic` keeps the backend running (unlike `none`, which is skipped) while
		// leaving every feature untouched — the feature must stay in backlog.
		expect(work.kind).toBe('generic');
		expect(work.id).toBe('directive');
		const feature = await store.readFeature('feature-claimable');
		expect(feature.status).toBe('backlog');
	});

	test('directive processResult requires an explicit completion result', async () => {
		const { projectDir, store } = await makeProject('directive-process-result');
		const mode = createModeHandler(
			plan(projectDir, ['--prompt', 'Review all requested artifacts.']),
		);
		const context = { projectDir, store };
		const work = await mode.selectWork(context);
		const baseRun = {
			events: [],
			exitCode: 0,
			filesModified: [],
			selectedWork: work,
			transcript: '',
		};

		const missing = await mode.processResult(context, baseRun);
		expect(missing.complete).toBe(false);
		expect(missing.fatal).toBeUndefined();

		const partial = await mode.processResult(context, {
			...baseRun,
			structuredResult: {
				directiveCompleted: false,
				reason: 'Required review contract is unreadable',
			},
		});
		expect(partial.complete).toBe(false);
		expect(partial.fatal).toEqual({ exitCode: 1, stopReason: 'blocked' });
		expect(partial.summary).toContain('Required review contract is unreadable');

		const done = await mode.processResult(context, {
			...baseRun,
			structuredResult: { directiveCompleted: true },
		});
		expect(done.complete).toBe(true);
		expect(done.fatal).toBeUndefined();
	});

	test('a bare custom prompt resolves to directive mode (covers direct --skill)', async () => {
		const { projectDir, store } = await makeProject('directive-bare-prompt');
		await store.writeFeature({
			id: 'feature-claimable',
			title: 'Claimable',
			status: 'backlog',
			passes: false,
			priority: 9,
		});

		// app.ts compiles --skill into customPrompt without setting
		// --directive, so a bare --prompt must still resolve to directive mode.
		const promptPlan = plan(projectDir, ['--prompt', 'Create a session report.']);
		expect(promptPlan.mode).toBe('directive');
		const work = await createModeHandler(promptPlan).selectWork({ projectDir, store });
		expect(work.kind).toBe('generic');
		const feature = await store.readFeature('feature-claimable');
		expect(feature.status).toBe('backlog');
	});

	test('coding mode keeps explicit feature focus strict', async () => {
		const { projectDir, store } = await makeProject('coding-explicit-feature');
		await store.writeFeature({
			id: 'feature-later',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		await store.writeFeature({
			id: 'feature-current',
			title: 'Current',
			status: 'backlog',
			passes: false,
			priority: 9,
		});

		const work = await createModeHandler(
			plan(projectDir, ['--feature', 'feature-current']),
		).selectWork({ projectDir, store });
		expect(work.kind).toBe('feature');
		expect(work.id).toBe('feature-current');
		expect(work.description).toBe('Current');
	});

	test('coding mode limits automatic selection to the active roadmap milestone', async () => {
		const { projectDir, store } = await makeProject('coding-roadmap-active-milestone');
		await store.writeRoadmap({
			milestones: { MVP: {}, v1: {} },
			features: {
				'feature-mvp': { milestone: 'MVP' },
				'feature-v1': { milestone: 'v1' },
			},
		});
		await store.writeFeature({
			id: 'feature-v1',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		await store.writeFeature({
			id: 'feature-mvp',
			status: 'backlog',
			passes: false,
			priority: 9,
		});

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });

		expect(work.kind).toBe('feature');
		expect(work.id).toBe('feature-mvp');
	});

	test('coding mode excludes audit findings unless --audit-findings is set', async () => {
		const { projectDir, store } = await makeProject('coding-audit-findings-optin');
		await store.writeFeature({
			id: 'audit-security-1-missing-validation',
			title: 'Missing validation',
			status: 'backlog',
			passes: false,
			priority: 2,
			auditSource: 'SECURITY',
		});

		const defaultWork = await createModeHandler(plan(projectDir)).selectWork({
			projectDir,
			store,
		});
		expect(defaultWork.kind).toBe('none');

		const sweepWork = await createModeHandler(
			plan(projectDir, ['--audit-findings']),
		).selectWork({ projectDir, store });
		expect(sweepWork.kind).toBe('feature');
		expect(sweepWork.id).toBe('audit-security-1-missing-validation');
	});

	test('audit-findings sweep narrows to the requested source', async () => {
		const { projectDir, store } = await makeProject('coding-audit-findings-source');
		// LOGIC carries the higher severity (priority 1) so it would win an unnarrowed sweep;
		// scoping to SECURITY must pick the SECURITY finding instead, proving the source filter.
		await store.writeFeature({
			id: 'audit-logic-1-broken-branch',
			status: 'backlog',
			passes: false,
			priority: 1,
			auditSource: 'LOGIC',
		});
		await store.writeFeature({
			id: 'audit-security-1-open-redirect',
			status: 'backlog',
			passes: false,
			priority: 2,
			auditSource: 'SECURITY',
		});

		const work = await createModeHandler(
			plan(projectDir, ['--audit-findings', 'SECURITY']),
		).selectWork({ projectDir, store });
		expect(work.kind).toBe('feature');
		expect(work.id).toBe('audit-security-1-open-redirect');
	});

	test('coding mode advances roadmap milestones after earlier work passes', async () => {
		const { projectDir, store } = await makeProject('coding-roadmap-advance');
		await store.writeRoadmap({
			milestones: { MVP: {}, v1: {} },
			features: {
				'feature-mvp': { milestone: 'MVP' },
				'feature-v1': { milestone: 'v1' },
			},
		});
		await store.writeFeature({
			id: 'feature-mvp',
			status: 'completed',
			passes: true,
			priority: 1,
		});
		await store.writeFeature({
			id: 'feature-v1',
			status: 'backlog',
			passes: false,
			priority: 9,
		});
		// Post-MVP work is born waiting_approval (creation parking policy); a human approval
		// returns it to backlog, which is the state milestone advancement selects from.
		expect((await store.readFeature('feature-v1')).status).toBe('waiting_approval');
		await store.writeFeature({
			id: 'feature-v1',
			status: 'backlog',
			passes: false,
			priority: 9,
		});

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });

		expect(work.kind).toBe('feature');
		expect(work.id).toBe('feature-v1');
	});

	test('coding mode blocks when roadmap features are unmapped', async () => {
		const { projectDir, store } = await makeProject('coding-roadmap-unmapped');
		await store.writeRoadmap({
			milestones: { MVP: {} },
			features: {},
		});
		await store.writeFeature({
			id: 'feature-new',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		// writeFeature auto-assigns unmapped features; rewrite roadmap.json back to the
		// unmapped drift state so the coding-gate detection path is exercised.
		await writeFile(
			join(store.metadataDir, 'roadmap.json'),
			`${JSON.stringify({ milestones: { MVP: {} }, features: {} })}\n`,
		);

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });
		const data = work.data as { roadmapGate?: { unmappedFeatureDirectories?: string[] } };

		expect(work.kind).toBe('none');
		expect(work.description).toContain('Roadmap gate blocked coding');
		// The directory names must be in the description — a bare count gives the operator
		// nothing to fix.
		expect(work.description).toContain('feature-new');
		expect(data.roadmapGate?.unmappedFeatureDirectories).toEqual(['feature-new']);
	});

	test('coding mode blocks explicit features outside the active roadmap milestone', async () => {
		const { projectDir, store } = await makeProject('coding-roadmap-explicit-later');
		await store.writeRoadmap({
			milestones: { MVP: {}, v1: {} },
			features: {
				'feature-mvp': { milestone: 'MVP' },
				'feature-v1': { milestone: 'v1' },
			},
		});
		await store.writeFeature({
			id: 'feature-mvp',
			status: 'backlog',
			passes: false,
			priority: 9,
		});
		await store.writeFeature({
			id: 'feature-v1',
			status: 'backlog',
			passes: false,
			priority: 1,
		});

		const work = await createModeHandler(
			plan(projectDir, ['--feature', 'feature-v1']),
		).selectWork({ projectDir, store });

		expect(work.kind).toBe('none');
		expect(work.description).toBe(
			"Record 'feature-v1' belongs to milestone v1, and MVP is still open.",
		);
	});

	test('coding mode blocks explicit unmapped features', async () => {
		const { projectDir, store } = await makeProject('coding-roadmap-explicit-unmapped');
		await store.writeRoadmap({
			milestones: { MVP: {} },
			features: {},
		});
		await store.writeFeature({
			id: 'feature-new',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		// writeFeature auto-assigns unmapped features; rewrite roadmap.json back to the
		// unmapped drift state so the explicit-feature gate rejection is exercised.
		await writeFile(
			join(store.metadataDir, 'roadmap.json'),
			`${JSON.stringify({ milestones: { MVP: {} }, features: {} })}\n`,
		);

		const work = await createModeHandler(
			plan(projectDir, ['--feature', 'feature-new']),
		).selectWork({ projectDir, store });

		expect(work.kind).toBe('none');
		expect(work.description).toContain('missing roadmap milestone assignments');
	});

	test('coding mode ignores audit findings unless explicitly filtered', async () => {
		const { projectDir, store } = await makeProject('coding-audit-filter');
		await store.writeFeature({
			id: 'feature-core',
			title: 'Core',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		await store.writeFeature({
			id: 'audit-security-100-existing',
			title: 'Security finding',
			status: 'backlog',
			passes: false,
			priority: 2,
			auditSource: 'SECURITY',
		});

		const defaultWork = await createModeHandler(plan(projectDir)).selectWork({
			projectDir,
			store,
		});
		expect(defaultWork.kind).toBe('feature');
		expect(defaultWork.id).toBe('feature-core');

		const work = await createModeHandler(
			plan(projectDir, ['--filter-by', 'id', '--filter', 'audit-*']),
		).selectWork({ projectDir, store });

		expect(work.kind).toBe('feature');
		expect(work.id).toBe('audit-security-100-existing');
	});

	test('coding mode skips filtered audit features with unmet dependencies', async () => {
		const { projectDir, store } = await makeProject('coding-audit-filter-dependencies');
		await store.writeFeature({
			id: 'prompt-compilation',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		await store.writeFeature({
			id: 'audit-mode-processing',
			title: 'Audit Mode Processing',
			status: 'backlog',
			passes: false,
			priority: 1,
			dependencies: ['prompt-compilation'],
		});
		await store.writeFeature({
			id: 'audit-hygiene-100-ready',
			title: 'Ready audit finding',
			status: 'backlog',
			passes: false,
			priority: 2,
			auditSource: 'HYGIENE',
		});

		const work = await createModeHandler(
			plan(projectDir, ['--filter-by', 'id', '--filter', 'audit-*']),
		).selectWork({ projectDir, store });

		expect(work.kind).toBe('feature');
		expect(work.id).toBe('audit-hygiene-100-ready');
	});

	test('coding mode does not select synthetic artifact or audit maintenance', async () => {
		const { projectDir, store } = await makeProject('coding-ignores-maintenance');
		const specPath = join(projectDir, '.aidd', 'spec.md');
		await writeFile(specPath, '# Spec\n');
		const stale = new Date('2026-01-01T00:00:00.000Z');
		await utimes(specPath, stale, stale);
		await mkdir(join(projectDir, '.aidd', 'audits'), { recursive: true });
		await writeFile(join(projectDir, '.aidd', 'audits', 'SECURITY.md'), '# Security\n');
		await store.writeFeature({
			id: 'feature-core',
			title: 'Core feature',
			status: 'backlog',
			passes: false,
			priority: 1,
		});

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });

		expect(work.kind).toBe('feature');
		expect(work.id).toBe('feature-core');
	});

	test('coding mode reports no work when all features pass', async () => {
		const { projectDir, store } = await makeProject('coding-empty');
		await store.writeFeature({ id: 'feature-done', status: 'completed', passes: true });

		const work = await createModeHandler(plan(projectDir)).selectWork({ projectDir, store });
		expect(work.kind).toBe('none');
		expect(work.id).toBe('no-work');
	});

	test('coding mode ignores completion marker when feature metadata was not updated', async () => {
		const { projectDir, store } = await makeProject('coding-marker-ignored');
		await store.writeFeature({
			id: 'feature-core',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					id: 'feature-core',
					kind: 'feature',
					description: 'Feature Core',
				},
				structuredResult: {
					featureId: 'feature-core',
					status: 'completed',
					passes: true,
				},
			},
		);

		const feature = await store.readFeature('feature-core');
		expect(result.complete).toBe(false);
		expect(result.summary).toContain('completion marker ignored');
		expect(result.artifacts?.completedFeature).toBeNull();
		expect(result.artifacts?.completionMarkerIgnored).toContain('metadata');
		expect(feature.status).toBe('backlog');
		expect(feature.passes).toBe(false);
	});

	test('coding mode accepts completion marker when feature metadata is already complete', async () => {
		const { projectDir, store } = await makeProject('coding-marker-accepted');
		await store.writeFeature({
			id: 'feature-core',
			status: 'completed',
			passes: true,
			updatedAt: '2026-05-08T00:00:00.000Z',
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					id: 'feature-core',
					kind: 'feature',
					description: 'Feature Core',
				},
				structuredResult: {
					featureId: 'feature-core',
					status: 'completed',
					passes: true,
				},
			},
		);

		const feature = await store.readFeature('feature-core');
		expect(result.complete).toBe(true);
		expect(result.artifacts?.completedFeature).toBe('feature-core');
		expect(result.artifacts?.completionMarkerIgnored).toBeUndefined();
		expect(feature.updatedAt).toBe('2026-05-08T00:00:00.000Z');
	});

	test('coding mode accepts selected feature completion', async () => {
		const { projectDir, store } = await makeProject('coding-marker-selected-accepted');
		await store.writeFeature({
			id: 'feature-core',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		const mode = createModeHandler(plan(projectDir));
		const work = await mode.selectWork({ projectDir, store });
		await store.writeFeature({
			id: 'feature-core',
			status: 'completed',
			passes: true,
			updatedAt: '2026-05-08T00:00:00.000Z',
		});

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					featureId: 'feature-core',
					status: 'completed',
					passes: true,
				},
			},
		);

		expect(work.kind).toBe('feature');
		expect(result.artifacts?.completedFeature).toBe('feature-core');
		expect(result.artifacts?.completionMarkerIgnored).toBeUndefined();
	});

	test('coding mode rejects completion outside selected feature', async () => {
		const { projectDir, store } = await makeProject('coding-marker-rejected');
		await store.writeFeature({
			id: 'feature-core',
			status: 'backlog',
			passes: false,
			priority: 1,
		});
		await store.writeFeature({
			id: 'feature-outside',
			status: 'completed',
			passes: true,
			priority: 2,
		});
		const mode = createModeHandler(
			plan(projectDir, ['--filter-by', 'id', '--filter', 'feature-core']),
		);
		const work = await mode.selectWork({ projectDir, store });

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					featureId: 'feature-outside',
					status: 'completed',
					passes: true,
				},
			},
		);

		expect(result.artifacts?.completedFeature).toBeNull();
		expect(result.artifacts?.completionMarkerIgnored).toContain('selected feature');
	});

	test('coding mode parks completion claim that admits blocked live verification', async () => {
		const { projectDir, store } = await makeProject('coding-verification-blocked-park');
		await store.writeFeature({
			id: 'feature-live',
			status: 'completed',
			passes: true,
			priority: 1,
		});
		await store.writeFeature({
			id: 'feature-next',
			status: 'backlog',
			passes: false,
			priority: 2,
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [
					{
						chunk: 'Implemented the accessibility pass and unit tests are green, but the panel was unreachable so browser verification could not be performed — manual browser verification is required.\nAIDD_RESULT: {"featureId":"feature-live","status":"completed","passes":true}',
						type: 'assistant_text',
					},
				],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					id: 'feature-live',
					kind: 'feature',
					description: 'Live feature',
				},
				structuredResult: {
					featureId: 'feature-live',
					status: 'completed',
					passes: true,
				},
			},
		);

		const feature = await store.readFeature('feature-live');
		expect(result.complete).toBe(false);
		expect(result.artifacts?.completedFeature).toBeNull();
		expect(result.artifacts?.verificationBlockedParked).toBe('feature-live');
		expect(result.artifacts?.completionMarkerIgnored).toContain('blocked or skipped');
		expect(result.summary).toContain('completion marker ignored');
		expect(feature.status).toBe('blocked');
		expect(feature.passes).toBe(false);
		expect(feature.blockingContext?.reason).toBe('verification_blocked_claimed_complete');
		expect(feature.blockingContext).toMatchObject({
			outputExcerpt: expect.stringContaining('manual browser verification'),
		});
	});

	test('coding mode records an honest self-park when the agent emits no marker', async () => {
		const { projectDir, store } = await makeProject('coding-verification-self-park');
		// The agent invoked the STOP-AND-PARK hatch: it parked the feature itself and, per the
		// result contract, emitted no AIDD_RESULT. That must not read as a no-op iteration.
		await store.writeFeature({
			id: 'feature-live',
			status: 'waiting_approval',
			passes: false,
			priority: 1,
		});
		await store.writeFeature({
			id: 'feature-next',
			status: 'backlog',
			passes: false,
			priority: 2,
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [
					{
						// Deliberately phrased the way a real park reads, matching none of the
						// dishonest-claim admission patterns — the status transition is the signal.
						chunk: 'Feature parked correctly: live CLS verification remains unavailable, so no speculative UI changes were made. bun run smoke:qc passed.',
						type: 'assistant_text',
					},
				],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					data: { id: 'feature-live', status: 'in_progress' },
					id: 'feature-live',
					kind: 'feature',
					description: 'Live feature',
				},
			},
		);

		const feature = await store.readFeature('feature-live');
		expect(result.artifacts?.verificationBlockedParked).toBe('feature-live');
		expect(result.artifacts?.completedFeature).toBeNull();
		expect(result.summary).toContain('parked feature-live (live verification blocked)');
		// The run still exits 0 with stopReason 'completed', so the summary marker is the only
		// thing that stops the runs row — and any pipeline session built from it — reading green.
		expect(result.summary).toContain(parkedWorkMarker);
		// The agent's own STOP-AND-PARK stays waiting_approval; only a run's park is blocked.
		expect(feature.status).toBe('waiting_approval');
		expect(feature.blockingContext?.reason).toBe('verification_blocked_self_parked');
		expect(feature.blockingContext).toMatchObject({
			outputExcerpt: expect.stringContaining('remains unavailable'),
		});
	});

	// A re-park must describe itself, not the park before it. A real feature carried
	// "localhost:3000 refused the DevTools connection" into a later run that had actually reached
	// the app and parked for a completely different reason, leaving the decision queue showing a
	// wrong-port problem that no longer existed.
	test('coding mode refreshes a stale blockingContext on a fresh park', async () => {
		const { projectDir, store } = await makeProject('coding-repark');
		await store.writeFeature({
			id: 'feature-live',
			status: 'waiting_approval',
			passes: false,
			priority: 1,
			blockingContext: {
				commands: [],
				outcomeStatus: 'verification_blocked_self_parked',
				outputExcerpt: 'STALE: localhost:3000 refused the DevTools connection.',
				parkedAt: '2026-07-20T15:44:16.150Z',
				reason: 'verification_blocked_self_parked',
			},
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [
					{
						chunk: 'CLS reproduced at 0.112 but the trace captured no LayoutShift event, so no component can be safely changed.',
						type: 'assistant_text',
					},
				],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					data: { id: 'feature-live', status: 'backlog' },
					id: 'feature-live',
					kind: 'feature',
					description: 'Live feature',
				},
			},
		);

		const feature = await store.readFeature('feature-live');
		expect(result.artifacts?.verificationBlockedParked).toBe('feature-live');
		expect(feature.blockingContext).toMatchObject({
			outputExcerpt: expect.stringContaining('no LayoutShift event'),
		});
		expect(feature.blockingContext).not.toMatchObject({
			outputExcerpt: expect.stringContaining('STALE'),
		});
		expect(feature.blockingContext?.parkedAt).not.toBe('2026-07-20T15:44:16.150Z');
		// Parking the only eligible feature routes through the no-work branch, whose bare text
		// ("no approved incomplete feature work") reads as if the run found nothing to do.
		expect(result.summary).toContain('parked feature-live (live verification blocked)');
	});

	// run_1784560908095_4a64746b: `--feature <id>` re-dispatched a feature the previous run had
	// already parked. Reading the end state alone called that a fresh park; only the transition
	// distinguishes "this iteration parked it" from "it arrived parked".
	test('coding mode does not call an already-parked feature a fresh park', async () => {
		const { projectDir, store } = await makeProject('coding-already-parked');
		await store.writeFeature({
			id: 'feature-live',
			status: 'waiting_approval',
			passes: false,
			priority: 1,
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [
					{
						chunk: 'Feature parked correctly: live CLS verification remains unavailable.',
						type: 'assistant_text',
					},
				],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					data: { id: 'feature-live', status: 'waiting_approval' },
					id: 'feature-live',
					kind: 'feature',
					description: 'Live feature',
				},
			},
		);

		const feature = await store.readFeature('feature-live');
		expect(result.artifacts?.verificationBlockedParked).toBeUndefined();
		expect(feature.blockingContext).toBeUndefined();
	});

	test('coding mode does not treat a no-op iteration as a self-park', async () => {
		const { projectDir, store } = await makeProject('coding-verification-no-op');
		// Same admission prose, but the agent never parked anything: the feature is untouched.
		// One signal alone must never qualify, or every stalled run would launder into a park.
		await store.writeFeature({
			id: 'feature-live',
			status: 'in_progress',
			passes: false,
			priority: 1,
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [
					{
						chunk: 'The server was unreachable so the feature could not be verified.',
						type: 'assistant_text',
					},
				],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					data: { id: 'feature-live', status: 'in_progress' },
					id: 'feature-live',
					kind: 'feature',
					description: 'Live feature',
				},
			},
		);

		const feature = await store.readFeature('feature-live');
		expect(result.artifacts?.verificationBlockedParked).toBeUndefined();
		expect(feature.status).toBe('in_progress');
		expect(feature.blockingContext).toBeUndefined();
	});

	test('coding mode accepts completion whose prose reports genuine live verification', async () => {
		const { projectDir, store } = await makeProject('coding-verification-genuine');
		await store.writeFeature({
			id: 'feature-live',
			status: 'completed',
			passes: true,
			priority: 1,
		});
		const mode = createModeHandler(plan(projectDir));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [
					{
						chunk: 'Verified in the browser with agent-browser: drove the full flow, console errors empty, screenshots captured. bun run smoke:qc passed.\nAIDD_RESULT: {"featureId":"feature-live","status":"completed","passes":true}',
						type: 'assistant_text',
					},
				],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: {
					id: 'feature-live',
					kind: 'feature',
					description: 'Live feature',
				},
				structuredResult: {
					featureId: 'feature-live',
					status: 'completed',
					passes: true,
				},
			},
		);

		const feature = await store.readFeature('feature-live');
		expect(result.artifacts?.completedFeature).toBe('feature-live');
		expect(result.artifacts?.verificationBlockedParked).toBeUndefined();
		expect(result.artifacts?.completionMarkerIgnored).toBeUndefined();
		expect(feature.status).toBe('completed');
		expect(feature.passes).toBe(true);
	});

	test('blocked-verification detector matches admissions and ignores genuine verification', () => {
		const admissions = [
			'The designated browser check was blocked by a startup wedge, so verification was blocked.',
			'bun run smoke:qc could not be run in-session; typecheck and lint pass individually.',
			'I was unable to verify the rendered page because the server would not boot.',
			'Skipping browser verification since agent-browser is unavailable in this environment.',
			'Manual browser verification is required: navigate to /projects and confirm the column.',
			'The endpoint cannot be verified against the running panel; it predates this route.',
		];
		for (const admission of admissions) {
			const detected = detectBlockedVerificationAdmission([
				{ chunk: admission, type: 'assistant_text' },
			]);
			expect(detected?.excerpt).toBe(admission);
		}

		const genuine = [
			'Verified in the browser: drove the flow end-to-end and the console is clean.',
			'Verification passed: agent-browser errors returned empty and smoke:qc is green.',
			'The Continue click and auto-chain paths are proven by backend tests; the frontend was verified live.',
			'Let me verify the build completes before committing.',
		];
		for (const prose of genuine) {
			expect(
				detectBlockedVerificationAdmission([{ chunk: prose, type: 'assistant_text' }]),
			).toBeUndefined();
		}

		expect(
			detectBlockedVerificationAdmission([
				{
					chunk: 'raw tool output: manual browser verification is required',
					stream: 'stdout',
					type: 'raw_log',
				},
			]),
		).toBeUndefined();
	});

	test('blocked-verification admission is superseded by tool work that follows it', () => {
		// A mid-run blocker the agent then worked through must not park the feature: only prose
		// after the final tool event is the agent's standing claim about verification.
		const workedThrough = [
			{
				chunk: 'The dev server is down, so verification was blocked.',
				type: 'assistant_text',
			},
			{ args: { command: 'bun run start' }, tool: 'bash', type: 'tool_call' },
			{ result: 'server listening on :3000', tool: 'bash', type: 'tool_result' },
			{
				chunk: 'Verified in the browser: the flow works end-to-end.',
				type: 'assistant_text',
			},
		] as const;
		expect(detectBlockedVerificationAdmission([...workedThrough])).toBeUndefined();

		// The same admission with no tool work after it is final and still parks.
		const finalAdmission = [
			{ args: { command: 'bun run start' }, tool: 'bash', type: 'tool_call' },
			{ result: 'EADDRINUSE', tool: 'bash', type: 'tool_result' },
			{
				chunk: 'The dev server is down, so verification was blocked.',
				type: 'assistant_text',
			},
		] as const;
		expect(detectBlockedVerificationAdmission([...finalAdmission])?.phrase).toBe(
			'verification was blocked',
		);
	});

	test('validate mode selects feature contract issues', async () => {
		const { projectDir, store } = await makeProject('validate');
		await store.writeFeature({ id: 'feature-bad', status: 'backlog', passes: true });

		const work = await createModeHandler(plan(projectDir, ['--validate'])).selectWork({
			projectDir,
			store,
		});
		expect(work.kind).toBe('validation');
		expect(work.description).toContain('1 feature contract issue');
	});

	test('todo mode selects first incomplete todo from .aidd/todo.md', async () => {
		const { projectDir, store } = await makeProject('todo');
		await writeFile(
			join(projectDir, '.aidd', 'todo.md'),
			'- [x] done\n- [ ] first\n- [ ] second\n',
		);

		const work = await createModeHandler(plan(projectDir, ['--todo'])).selectWork({
			projectDir,
			store,
		});
		expect(work.kind).toBe('todo');
		expect(work.description).toBe('first');
	});

	test('interview mode selects next unanswered heading question', async () => {
		const { projectDir, store } = await makeProject('interview-select');
		await writeFile(
			join(projectDir, '.aidd', 'questions.md'),
			'## First question?\nDetails one.\n\n## Second question?\nDetails two.\n',
		);
		await mkdir(join(projectDir, '.aidd', 'responses'), { recursive: true });
		// An answer counts by the question it records, not by its file name.
		await writeFile(
			join(projectDir, '.aidd', 'responses', 'response1.md'),
			'# Q1\n\n## Question\n\n## First question?\nDetails one.\n\n## Response\n\ndone\n',
		);

		const work = await createModeHandler(plan(projectDir, ['--interview'])).selectWork({
			projectDir,
			store,
		});

		expect(work.id).toBe('question-2');
		expect(work.description).toContain('Second question?');
	});

	test('interview mode skips non-question scaffolding headings', async () => {
		const { projectDir, store } = await makeProject('interview-questionnaire');
		await writeFile(
			join(projectDir, '.aidd', 'questions.md'),
			[
				'# Onboarding Interview - aidd',
				'',
				'## Legend',
				'',
				'- **[CRITICAL]** Must answer before assuming ownership',
				'',
				'## 1. Product Intent & Vision',
				'',
				'- **[CRITICAL]** What must be true before v1?',
				'- **[HIGH]** Which users matter most?',
				'',
				'## Summary',
				'',
				'1. What must be true before v1?',
				'',
			].join('\n'),
		);

		const mode = createModeHandler(plan(projectDir, ['--interview']));
		const work = await mode.selectWork({ projectDir, store });
		const promptPlan = await mode.buildPromptPlan({ projectDir, store }, work);

		// Each bullet is a question, as in the panel; the category heading is not one, and Legend and
		// Summary are skipped (the Legend bullet and the Summary's repeated line are not questions).
		expect(work.id).toBe('question-1');
		expect(work.description).toContain('What must be true before v1?');
		expect(work.description).not.toContain('Must answer before assuming ownership');
		expect(promptPlan.variables.interviewTotalQuestions).toBe(2);
	});

	test('interview mode selects first missing response by question number', async () => {
		const { projectDir, store } = await makeProject('interview-gap');
		await writeFile(join(projectDir, '.aidd', 'questions.md'), 'First?\nSecond?\nThird?\n');
		await mkdir(join(projectDir, '.aidd', 'responses'), { recursive: true });
		await writeFile(join(projectDir, '.aidd', 'responses', 'response2.md'), 'done\n');

		const work = await createModeHandler(plan(projectDir, ['--interview'])).selectWork({
			projectDir,
			store,
		});

		expect(work.id).toBe('question-1');
		expect(work.description).toBe('First?');
	});

	test('interview mode rejects files with no parsed questions', async () => {
		const { projectDir, store } = await makeProject('interview-empty');
		await writeFile(
			join(projectDir, '.aidd', 'questions.md'),
			'This is a note, not a question.\n',
		);

		await expect(
			createModeHandler(plan(projectDir, ['--interview'])).selectWork({ projectDir, store }),
		).rejects.toThrow('Interview questions file has no parsed questions');
	});

	test('interview mode writes structured response and index', async () => {
		const { projectDir, store } = await makeProject('interview-write');
		await writeFile(join(projectDir, '.aidd', 'questions.md'), 'What is here?\nWhat next?\n');
		const interviewPlan = plan(projectDir, ['--interview']);
		const mode = createModeHandler(interviewPlan);
		const work = await mode.selectWork({ projectDir, store });
		const promptPlan = await mode.buildPromptPlan({ projectDir, store }, work);

		expect(promptPlan.variables.interviewQuestionNumber).toBe(1);
		expect(promptPlan.variables.interviewTotalQuestions).toBe(2);
		expect(promptPlan.variables.interviewQuestionText).toBe('What is here?');

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					responseMarkdown: '# Question 1: What is here?\n\n## Response\n\nIt is a test.',
				},
			},
		);

		const responsePath = (result.artifacts?.responsePath as string | undefined) ?? '';
		await expect(readFile(responsePath, 'utf8')).resolves.toContain('It is a test.');
		const index = await readFile(join(projectDir, '.aidd', 'responses.md'), 'utf8');
		expect(index).toContain(
			'| 1 | What is here? | Done | [response1.md](responses/response1.md) |',
		);
		expect(index).toContain('| 2 | What next? | Pending | - |');
		expect(index).toContain('**Progress:** 1 / 2 questions answered');
		expect(result.complete).toBe(false);
	});

	test('interview mode preserves response file written by the agent', async () => {
		const { projectDir, store } = await makeProject('interview-preserve-response');
		await writeFile(join(projectDir, '.aidd', 'questions.md'), 'What is here?\n');
		const interviewPlan = plan(projectDir, ['--interview']);
		const mode = createModeHandler(interviewPlan);
		const work = await mode.selectWork({ projectDir, store });
		const responsePath = join(projectDir, '.aidd', 'responses', 'response1.md');
		await mkdir(join(projectDir, '.aidd', 'responses'), { recursive: true });
		await writeFile(responsePath, '# Written by backend\n\nKeep this content.\n');

		await mode.processResult(
			{ projectDir, store },
			{
				events: [{ type: 'assistant_text', chunk: 'fallback content' }],
				exitCode: 0,
				filesModified: [responsePath],
				transcript: '',
				selectedWork: work,
			},
		);

		await expect(readFile(responsePath, 'utf8')).resolves.toContain('Keep this content.');
		await expect(readFile(responsePath, 'utf8')).resolves.not.toContain('fallback content');
	});

	test('interview mode completes after final response', async () => {
		const { projectDir, store } = await makeProject('interview-complete');
		await writeFile(join(projectDir, '.aidd', 'questions.md'), 'What is here?\n');
		const mode = createModeHandler(plan(projectDir, ['--interview']));
		const work = await mode.selectWork({ projectDir, store });

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					responseMarkdown:
						'# Question 1: What is here?\n\n## Response\n\nIt is complete.',
				},
			},
		);

		expect(result.complete).toBe(true);
	});

	test('interview question generation escalates on retry and goes fatal after repeated misses', async () => {
		const { projectDir, store } = await makeProject('interview-generate-retries');
		const mode = createModeHandler(plan(projectDir, ['--interview']));
		const context = { projectDir, store };
		const work = await mode.selectWork(context);
		expect(work.id).toBe('generate-questions');

		const missedRun = {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
		};

		const firstPrompt = await mode.buildPromptPlan(context, work);
		expect(firstPrompt.customDirective).not.toContain('RETRY');

		const first = await mode.processResult(context, missedRun);
		expect(first.complete).toBe(false);
		expect(first.fatal).toBeUndefined();

		const retryPrompt = await mode.buildPromptPlan(context, work);
		expect(retryPrompt.customDirective).toContain('RETRY 2');
		expect(retryPrompt.customDirective).toContain('.aidd/questions.md');

		const second = await mode.processResult(context, missedRun);
		expect(second.fatal).toBeUndefined();

		const third = await mode.processResult(context, missedRun);
		expect(third.complete).toBe(false);
		expect(third.fatal).toEqual({ exitCode: 75, stopReason: 'flailing' });
		expect(third.summary).toContain('not created after 3 attempt(s)');
	});

	test('interview question generation succeeds after a retry when the file appears', async () => {
		const { projectDir, store } = await makeProject('interview-generate-recovers');
		const mode = createModeHandler(plan(projectDir, ['--interview']));
		const context = { projectDir, store };
		const work = await mode.selectWork(context);

		const missedRun = {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
		};
		const first = await mode.processResult(context, missedRun);
		expect(first.complete).toBe(false);

		await writeFile(join(projectDir, '.aidd', 'questions.md'), '## What is here?\n');
		const second = await mode.processResult(context, missedRun);
		expect(second.complete).toBe(true);
		expect(second.fatal).toBeUndefined();
		expect(second.summary).toBe('interview questions generated');
	});

	test('interview question generation treats an empty or question-less file as a miss', async () => {
		const { projectDir, store } = await makeProject('interview-generate-empty-file');
		const mode = createModeHandler(plan(projectDir, ['--interview']));
		const context = { projectDir, store };
		const work = await mode.selectWork(context);
		// The agent created the file but put no questions in it — success now would only
		// make the next run's selectWork throw on the unparseable file.
		await writeFile(join(projectDir, '.aidd', 'questions.md'), 'notes without questions\n');

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
		});

		expect(result.complete).toBe(false);
		expect(result.summary).toContain('no parseable questions file');
	});

	test('interview generation directives name the configured questions file for --interview FILE', async () => {
		const { projectDir, store } = await makeProject('interview-custom-file-directive');
		const mode = createModeHandler(
			plan(projectDir, ['--interview', 'docs/interview-questions.md']),
		);
		const context = { projectDir, store };
		const work = await mode.selectWork(context);

		const firstPrompt = await mode.buildPromptPlan(context, work);
		expect(firstPrompt.customDirective).toContain('docs/interview-questions.md');
		expect(firstPrompt.customDirective).not.toContain('.aidd/questions.md');

		await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
		});
		const retryPrompt = await mode.buildPromptPlan(context, work);
		expect(retryPrompt.customDirective).toContain('RETRY 2');
		expect(retryPrompt.customDirective).toContain('docs/interview-questions.md');
		expect(retryPrompt.customDirective).not.toContain('.aidd/questions.md');
	});

	test('audit mode creates audit finding features and report from structured result', async () => {
		const { projectDir, store } = await makeProject('audit-result');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY']);
		const mode = createModeHandler(auditPlan);
		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							title: 'Missing route validation',
							description: 'Verified: src/routes.ts:12 - body is unchecked',
							spec: 'Add TypeBox body schema to POST /items.',
							severity: 'High',
							affectedFiles: ['src/routes.ts'],
						},
					],
					reportMarkdown: '# SECURITY Audit Report\n\nOne finding.',
				},
			},
		);

		const features = await store.listFeatures({ includeAudit: true });
		const finding = features.find((feature) => feature.id.startsWith('audit-security-'));
		const reportPath = (result.artifacts?.reportPath as string | undefined) ?? '';
		const modeFilesCreated = result.artifacts?.modeFilesCreated as string[] | undefined;

		expect(result.summary).toContain('1 finding(s)');
		expect(finding).toMatchObject({
			title: 'Missing route validation',
			status: 'backlog',
			passes: false,
			priority: 2,
			auditSource: 'SECURITY',
			auditSeverity: 'High',
			affectedFiles: ['src/routes.ts'],
		});
		expect(String(finding?.spec)).toContain('Update those feature.json spec(s)');
		expect(modeFilesCreated).toContain(
			join(projectDir, '.aidd', 'features', finding?.id ?? '', 'feature.json'),
		);
		expect(modeFilesCreated).toContain(reportPath);
		await expect(readFile(reportPath, 'utf8')).resolves.toContain('One finding.');
	});

	test('audit mode withholds a measurement score that no instrument backs', async () => {
		const { projectDir, store } = await makeProject('audit-unmeasured-score');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'PERFORMANCE']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'PERFORMANCE', description: 'Run PERFORMANCE audit' },
				structuredResult: {
					auditFindings: [],
					noFindingsJustification:
						'Inspected frontend/vite.config.ts and frontend/src/routes.tsx; lazy routes and compiler are on.',
					reportMarkdown:
						'# PERFORMANCE Audit Report\n\n**Overall Performance Score:** 84/100\n\nNo logs/crawltest.json present; scored code-level only.\n',
					instruments: [
						{
							name: 'crawltest',
							kind: 'banana',
							target: 'routes',
							evidence: 'logs/crawltest.json',
							measured: 'claimed p75 web vitals',
							verified: true,
						},
					],
				},
			},
		);

		const reportPath = (result.artifacts?.reportPath as string | undefined) ?? '';
		const persisted = await readFile(reportPath, 'utf8');
		expect(persisted).toContain('**Overall Performance Score:** SKIPPED / data-unavailable');
		expect(persisted).not.toContain('84/100');
		expect(persisted).toContain('## Score Withheld - No Validated Instrument');
		expect(persisted).toContain(
			'- `crawltest`: invalid kind (expected artifact, probe, or script)',
		);
		expect(persisted).toContain('No logs/crawltest.json present');
		expect(result.summary).toContain(
			'WARNING: 1 measurement audit report(s) declared a numeric score',
		);
		expect(result.artifacts?.instrumentContractWarning).toBeString();
	});

	test('audit mode withholds Lighthouse table scores at report persistence', async () => {
		const { projectDir, store } = await makeProject('audit-lighthouse-table-score');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'LIGHTHOUSE']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'LIGHTHOUSE', description: 'Run LIGHTHOUSE audit' },
				structuredResult: {
					auditFindings: [],
					noFindingsJustification:
						'Attempted Lighthouse capture for frontend/src/App.tsx, but no JSON artifact was produced.',
					reportMarkdown: [
						'# Lighthouse Audit Report',
						'',
						'## Overall Score Comparison',
						'',
						'| Category | Mobile | Desktop |',
						'| --- | ---: | ---: |',
						'| Performance | 65 | 92 |',
					].join('\n'),
				},
			},
		);

		const reportPath = (result.artifacts?.reportPath as string | undefined) ?? '';
		const persisted = await readFile(reportPath, 'utf8');
		expect(persisted).toContain(
			'| Performance | SKIPPED / data-unavailable | SKIPPED / data-unavailable |',
		);
		expect(persisted).toContain('## Score Withheld - No Validated Instrument');
		expect(result.summary).toContain(
			'WARNING: 1 measurement audit report(s) declared a numeric score',
		);
	});

	test('audit mode persists a measurement score backed by a validated instrument', async () => {
		const { projectDir, store } = await makeProject('audit-measured-score');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'PERFORMANCE']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'PERFORMANCE', description: 'Run PERFORMANCE audit' },
				structuredResult: {
					auditFindings: [],
					noFindingsJustification:
						'Parsed logs/critical-path.json from the preview build; entry payload is within budget.',
					reportMarkdown:
						'# PERFORMANCE Audit Report\n\n**Overall Performance Score:** 84/100\n',
					instruments: [
						{
							name: 'check:critical-path',
							kind: 'script',
							target: 'frontend/dist',
							evidence: 'logs/critical-path.json (mtime 2026-07-20T03:11:02Z)',
							measured: 'entry + modulepreload brotli bytes; build=preview',
							verified: true,
						},
					],
				},
			},
		);

		const reportPath = (result.artifacts?.reportPath as string | undefined) ?? '';
		await expect(readFile(reportPath, 'utf8')).resolves.toContain(
			'**Overall Performance Score:** 84/100',
		);
		expect(result.summary).not.toContain('WARNING: 1 measurement audit report(s)');
		expect(result.artifacts?.instrumentContractWarning).toBeUndefined();
	});

	test('audit mode records a same-day report rewrite as edited, not created', async () => {
		const { projectDir, store } = await makeProject('audit-report-rewrite');
		await store.writeAuditReport('SECURITY', '# Earlier run today');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [],
					noFindingsJustification:
						'Verified all routes in src/routes.ts declare TypeBox schemas; no unvalidated input paths remain.',
					reportMarkdown: '# SECURITY Audit Report\n\nClean re-run.',
				},
			},
		);

		const reportPath = (result.artifacts?.reportPath as string | undefined) ?? '';
		expect(result.artifacts?.modeFilesEdited).toContain(reportPath);
		expect(result.artifacts?.modeFilesCreated).not.toContain(reportPath);
		await expect(readFile(reportPath, 'utf8')).resolves.toContain('Clean re-run.');
	});

	test('audit mode records the roadmap assignment write as an edit', async () => {
		const { projectDir, store } = await makeProject('audit-roadmap-assignment');
		await store.writeRoadmap({ milestones: { MVP: {} }, features: {} });
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							title: 'Missing route validation',
							description: 'Verified: src/routes.ts:12 - body is unchecked',
							spec: 'Add TypeBox body schema to POST /items.',
							severity: 'High',
							affectedFiles: ['src/routes.ts'],
						},
					],
					reportMarkdown: '# SECURITY Audit Report\n\nOne finding.',
				},
			},
		);

		const roadmapPath = join(projectDir, '.aidd', 'roadmap.json');
		expect(result.artifacts?.modeFilesEdited).toContain(roadmapPath);
		expect(result.artifacts?.modeFilesCreated).not.toContain(roadmapPath);
	});

	test('audit mode does not record an unreadable roadmap as edited', async () => {
		const { projectDir, store } = await makeProject('audit-roadmap-unreadable');
		const roadmapPath = join(projectDir, '.aidd', 'roadmap.json');
		await writeFile(roadmapPath, '{not valid json');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							title: 'Missing route validation',
							description: 'Verified: src/routes.ts:12 - body is unchecked',
							spec: 'Add TypeBox body schema to POST /items.',
							severity: 'High',
							affectedFiles: ['src/routes.ts'],
						},
					],
					reportMarkdown: '# SECURITY Audit Report\n\nOne finding.',
				},
			},
		);

		const modeFilesCreated = result.artifacts?.modeFilesCreated as string[];
		expect(result.artifacts?.modeFilesEdited).not.toContain(roadmapPath);
		expect(modeFilesCreated.some((path) => path.endsWith('feature.json'))).toBe(true);
		await expect(readFile(roadmapPath, 'utf8')).resolves.toBe('{not valid json');
	});

	test('audit mode skips duplicate open findings by source and title', async () => {
		const { projectDir, store } = await makeProject('audit-duplicate');
		await store.writeFeature({
			id: 'audit-security-100-existing',
			title: 'Existing issue',
			status: 'backlog',
			passes: false,
			auditSource: 'SECURITY',
			affectedFiles: ['src/existing.ts'],
		});
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, runId: 'run-audit-duplicate', store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							title: 'Existing issue',
							description:
								'Verified: src/other.ts:4 - same issue as the open finding',
							spec: 'Fix the existing issue.',
							severity: 'Low',
							affectedFiles: ['src/other.ts'],
						},
					],
				},
			},
		);

		const auditFeatures = (await store.listFeatures({ includeAudit: true })).filter((feature) =>
			feature.id.startsWith('audit-security-'),
		);
		const suppressedEvents = (await store.readFindingEvents()).filter(
			(event) => event.event === 'suppressed-duplicate',
		);
		expect(result.artifacts?.findingsCreated).toBe(0);
		expect(result.artifacts?.suppressedDuplicateCount).toBe(suppressedEvents.length);
		expect(result.summary).toContain('1 pre-existing');
		expect(auditFeatures).toHaveLength(1);
		expect(suppressedEvents).toHaveLength(1);
	});

	test('audit mode persists both findings when ids collide in one run', async () => {
		const { projectDir, store } = await makeProject('audit-id-collision');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							id: 'audit-security-100-collide',
							title: 'First distinct finding',
							description: 'Verified: src/first.ts:10 - first issue',
							spec: 'Fix the first issue.',
							severity: 'High',
							affectedFiles: ['src/first.ts'],
						},
						{
							id: 'audit-security-100-collide',
							title: 'Second distinct finding',
							description: 'Verified: src/second.ts:20 - second issue',
							spec: 'Fix the second issue.',
							severity: 'Medium',
							affectedFiles: ['src/second.ts'],
						},
					],
				},
			},
		);

		const auditFeatures = (await store.listFeatures({ includeAudit: true }))
			.filter((feature) => feature.id.startsWith('audit-security-100-collide'))
			.sort((a, b) => a.id.localeCompare(b.id));

		expect(result.artifacts?.findingsCreated).toBe(2);
		expect(auditFeatures).toHaveLength(2);
		expect(auditFeatures.map((feature) => feature.id)).toEqual([
			'audit-security-100-collide',
			'audit-security-100-collide-2',
		]);
		expect(auditFeatures.map((feature) => feature.title)).toEqual([
			'First distinct finding',
			'Second distinct finding',
		]);
	});

	test('audit mode hands each session one audit when several are named', async () => {
		const { projectDir, store } = await makeProject('audit-serial-selection');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const work = await mode.selectWork({ projectDir, store });
		const promptPlan = await mode.buildPromptPlan({ projectDir, store }, work);

		expect(work.id).toBe('SECURITY');
		expect(work.description).toBe('Run SECURITY audit');
		expect(work.data).toMatchObject({ current: 'SECURITY' });
		expect(work.data).not.toHaveProperty('currentBatch');
		expect(promptPlan.variables.auditName).toBe('SECURITY');
		expect(promptPlan.variables).not.toHaveProperty('auditNames');
		expect(promptPlan.variables).not.toHaveProperty('auditBatchMode');
	});

	test('audit mode persists one audit per result and reports the run across sessions', async () => {
		const { projectDir, store } = await makeProject('audit-serial-result');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const securityWork = await mode.selectWork({ projectDir, store });

		const first = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: securityWork,
				structuredResult: {
					auditName: 'SECURITY',
					auditFindings: [
						{
							title: 'Missing auth guard',
							description: 'Verified: src/routes.ts:12 - guard missing',
							spec: 'Add requireAuth to POST /items.',
							severity: 'High',
							affectedFiles: ['src/routes.ts'],
						},
					],
					reportMarkdown: '# SECURITY Audit Report\n\nOne finding.',
				},
			},
		);

		const features = await store.listFeatures({ includeAudit: true });
		const securityFinding = features.find((feature) =>
			feature.id.startsWith('audit-security-'),
		);

		expect(first.complete).toBe(false);
		expect(first.summary).toStartWith('audit SECURITY finished with 1 finding(s)');
		expect(first.summary).toContain(
			'audit run so far: 1 of 2 audit(s) done, 1 finding(s) (1 new); 1 remain',
		);
		expect(first.artifacts).toMatchObject({
			auditName: 'SECURITY',
			completedAudits: ['SECURITY'],
			findingsCreated: 1,
			findingsTotal: 1,
			missingAudits: [],
			perAuditFindingTotals: { SECURITY: 1 },
			perAuditFindingsCreated: { SECURITY: 1 },
			remainingAudits: ['DEAD_CODE'],
			requestedAudits: ['SECURITY', 'DEAD_CODE'],
		});
		expect(first.artifacts).not.toHaveProperty('auditBatchMode');
		expect(first.artifacts).not.toHaveProperty('selectedAuditBatch');
		expect(first.artifacts?.modeFilesCreated).toEqual(
			expect.arrayContaining([
				join(projectDir, '.aidd', 'features', securityFinding?.id ?? '', 'feature.json'),
			]),
		);
		expect(securityFinding).toMatchObject({
			auditSource: 'SECURITY',
			auditSeverity: 'High',
			title: 'Missing auth guard',
		});

		const deadCodeWork = await mode.selectWork({ projectDir, store });
		expect(deadCodeWork.id).toBe('DEAD_CODE');
		const second = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: deadCodeWork,
				structuredResult: {
					auditName: 'DEAD_CODE',
					auditFindings: [],
					noFindingsJustification:
						'Ran rg for unreferenced exports in cli/src/**/*.ts and confirmed every match is imported by production code.',
					reportMarkdown: '# DEAD_CODE Audit Report\n\nNo findings.',
				},
			},
		);

		const reports = await store.listAuditReports();
		expect(second.complete).toBe(true);
		expect(second.summary).toContain(
			'audit run finished: 2 of 2 audit(s) done, 1 finding(s) (1 new)',
		);
		expect(second.artifacts).toMatchObject({
			completedAudits: ['DEAD_CODE'],
			remainingAudits: [],
		});
		expect(reports.some((report) => report.startsWith('SECURITY-'))).toBe(true);
		expect(reports.some((report) => report.startsWith('DEAD_CODE-'))).toBe(true);

		// The run's last word describes the whole run, not the fixed "nothing to do" line.
		const noWork = await mode.selectWork({ projectDir, store });
		expect(noWork).toMatchObject({ id: 'no-work', kind: 'none' });
		const finalResult = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				selectedWork: noWork,
				skipped: true,
				transcript: '',
			},
		);
		expect(finalResult.summary).toBe(
			'audit run finished: 2 of 2 audit(s) done, 1 finding(s) (1 new)',
		);
	});

	// One session, one audit: a result carrying an array of reports is not audit output at all,
	// so nothing in it can be persisted on the strength of a single session.
	test('audit mode does not accept a result carrying several reports', async () => {
		const { projectDir, store } = await makeProject('audit-multi-report-result');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const work = await mode.selectWork({ projectDir, store });

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					auditReports: [
						{
							auditName: 'SECURITY',
							auditFindings: [],
							noFindingsJustification:
								'Inspected src/routes.ts and confirmed every route declares an input schema.',
							reportMarkdown: '# SECURITY Audit Report',
						},
						{
							auditName: 'DEAD_CODE',
							auditFindings: [],
							noFindingsJustification:
								'Ran rg for unreferenced exports in cli/src/**/*.ts and confirmed every match is imported by production code.',
							reportMarkdown: '# DEAD_CODE Audit Report',
						},
					],
				},
			},
		);

		expect(await store.listAuditReports()).toEqual([]);
		expect(result.complete).toBe(false);
		expect(result.summary).toStartWith(
			'audit SECURITY did not complete (no AIDD_RESULT structured output emitted); no report written',
		);
		expect(result.artifacts?.completedAudits).toEqual([]);
		expect(result.artifacts?.missingAudits).toEqual(['SECURITY']);
	});

	test('audit mode rejects a single unjustified zero-finding report', async () => {
		const { projectDir, store } = await makeProject('audit-single-no-findings');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [],
					noFindingsJustification: 'No issues found.',
					reportMarkdown: '# SECURITY Audit Report\n\nAll clean.',
				},
			},
		);

		expect(result.complete).toBe(false);
		expect(result.artifacts?.completedAudits).toEqual([]);
		expect(result.artifacts?.missingAudits).toEqual(['SECURITY']);
		expect(result.artifacts?.invalidAuditReports).toHaveLength(1);
		expect(await store.listAuditReports()).toEqual([]);
	});

	test('audit mode rejects an unjustified report without discarding an earlier valid one', async () => {
		const { projectDir, store } = await makeProject('audit-serial-mixed-unjustified');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const context = { projectDir, store };

		await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: await mode.selectWork(context),
			structuredResult: {
				auditName: 'SECURITY',
				auditFindings: [
					{
						title: 'Missing auth guard',
						description: 'Verified: src/routes.ts:12 - guard missing',
						spec: 'Add requireAuth to POST /items.',
						severity: 'High',
						affectedFiles: ['src/routes.ts'],
					},
				],
				reportMarkdown: '# SECURITY Audit Report\n\nOne finding.',
			},
		});
		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: await mode.selectWork(context),
			structuredResult: {
				auditName: 'DEAD_CODE',
				auditFindings: [],
				reportMarkdown: '# DEAD_CODE Audit Report\n\nLooks clean to me.',
			},
		});

		// A real finding from an earlier session must not immunize the unjustified empty
		// report that followed it.
		expect(result.complete).toBe(false);
		expect(result.artifacts?.completedAudits).toEqual([]);
		expect(result.artifacts?.missingAudits).toEqual(['DEAD_CODE']);
		expect(result.artifacts?.invalidAuditReports).toHaveLength(1);
		expect(result.artifacts?.remainingAudits).toEqual(['DEAD_CODE']);
		const reports = await store.listAuditReports();
		expect(reports.some((report) => report.startsWith('SECURITY-'))).toBe(true);
		expect(reports.some((report) => report.startsWith('DEAD_CODE-'))).toBe(false);
	});

	test('boilerplate command-only justification is not meaningful', async () => {
		const { projectDir, store } = await makeProject('audit-boilerplate-justification');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [],
					noFindingsJustification: 'I ran git status.',
					reportMarkdown: '# SECURITY Audit Report\n\nClean.',
				},
			},
		);

		expect(result.complete).toBe(false);
		expect(result.artifacts?.missingAudits).toEqual(['SECURITY']);
		expect(result.artifacts?.invalidAuditReports).toHaveLength(1);
		expect(await store.listAuditReports()).toEqual([]);
	});

	test('audit mode works through named audits in order and never selects more than one', async () => {
		const { projectDir, store } = await makeProject('audit-serial-order');
		const context = { projectDir, store };
		const ordered = createModeHandler(
			plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE,LOGIC']),
		);
		const selected: string[] = [];
		for (let session = 0; session < 3; session++) {
			const work = await ordered.selectWork(context);
			selected.push(work.id);
			await ordered.processResult(context, {
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					auditName: work.id,
					auditFindings: [],
					noFindingsJustification:
						'Inspected src/routes.ts and confirmed every route declares an input schema.',
					reportMarkdown: `# ${work.id} Audit Report`,
				},
			});
		}
		expect(selected).toEqual(['SECURITY', 'DEAD_CODE', 'LOGIC']);
		expect((await ordered.selectWork(context)).id).toBe('no-work');

		// Forty audits is the run that prompted this: one session was handed all of them.
		const names = Array.from({ length: 40 }, (_, index) => `AUDIT_${index + 1}`);
		const many = createModeHandler(plan(projectDir, ['--audit', names.join(',')]));
		const work = await many.selectWork(context);
		const promptPlan = await many.buildPromptPlan(context, work);
		expect(work.id).toBe('AUDIT_1');
		expect(work.description).toBe('Run AUDIT_1 audit');
		expect(work.data).toMatchObject({ current: 'AUDIT_1' });
		expect(promptPlan.variables.auditName).toBe('AUDIT_1');
		expect(JSON.stringify(promptPlan.variables)).not.toContain('AUDIT_2');
	});

	test('audit mode gives up on an audit rejected twice and moves on to the next', async () => {
		const { projectDir, store } = await makeProject('audit-serial-give-up');
		const context = { projectDir, store };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']));
		const rejected = async () => {
			const work = await mode.selectWork(context);
			expect(work.id).toBe('SECURITY');
			return await mode.processResult(context, {
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					auditName: 'SECURITY',
					auditFindings: [],
					noFindingsJustification: 'No issues found.',
					reportMarkdown: '# SECURITY Audit Report',
				},
			});
		};

		const first = await rejected();
		expect(first.summary).toStartWith(
			'audit SECURITY did not complete (report rejected by validation); no report written; failed attempt 1 of 2',
		);
		expect(first.artifacts).toMatchObject({
			abandonedAudits: [],
			remainingAudits: ['SECURITY', 'DEAD_CODE'],
		});

		const second = await rejected();
		expect(second.complete).toBe(false);
		expect(second.summary).toContain('failed attempt 2 of 2');
		expect(second.summary).toContain('gave up after 2 failed attempts: SECURITY');
		expect(second.artifacts).toMatchObject({
			abandonedAudits: ['SECURITY'],
			missingAudits: ['SECURITY'],
			remainingAudits: ['DEAD_CODE'],
		});
		expect(await store.listAuditReports()).toEqual([]);
		expect((await mode.selectWork(context)).id).toBe('DEAD_CODE');
	});

	test('audit mode counts a failed session against the audit', async () => {
		const { projectDir, store } = await makeProject('audit-serial-failed-session');
		const context = { projectDir, store };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']));
		const work = await mode.selectWork(context);
		const failed = { events: [], filesModified: [], selectedWork: work, transcript: '' };

		const exited = await mode.processResult(context, { ...failed, exitCode: 1 });
		expect(exited.summary).toStartWith(
			'audit SECURITY did not complete (agent exited 1); no report written; failed attempt 1 of 2',
		);
		const silent = await mode.processResult(context, { ...failed, exitCode: 0 });
		expect(silent.summary).toContain('no AIDD_RESULT structured output emitted');
		expect(silent.artifacts?.abandonedAudits).toEqual(['SECURITY']);
		expect(silent.artifacts?.failedAttempt).toBe(2);
		expect((await mode.selectWork(context)).id).toBe('DEAD_CODE');
	});

	// A stop, an interruption, a safety stop, and a rate limit are not the audit's failure. If
	// they counted, two rate-limit waits would have the run give up on an audit nothing ran.
	test('audit mode does not count a session that ended for a reason that is not the audit', async () => {
		const { projectDir, store } = await makeProject('audit-serial-uncounted-session');
		const context = { projectDir, store };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']));
		const work = await mode.selectWork(context);
		const failed = { events: [], filesModified: [], selectedWork: work, transcript: '' };

		for (const exitCode of [74, 124, 75, 78, 130]) {
			const result = await mode.processResult(context, { ...failed, exitCode });
			expect(result.summary).toStartWith(
				`audit SECURITY did not complete (agent exited ${exitCode}); no report written; not counted as a failed attempt at the audit`,
			);
			expect(result.complete).toBe(false);
			expect(result.artifacts).not.toHaveProperty('failedAttempt');
			expect(result.artifacts).toMatchObject({
				abandonedAudits: [],
				missingAudits: ['SECURITY'],
				remainingAudits: ['SECURITY', 'DEAD_CODE'],
			});
		}
		expect((await mode.selectWork(context)).id).toBe('SECURITY');
		// A timeout and a provider error are the session's own failure and do count.
		const timedOut = await mode.processResult(context, { ...failed, exitCode: 71 });
		expect(timedOut.artifacts?.failedAttempt).toBe(1);
		const providerError = await mode.processResult(context, { ...failed, exitCode: 72 });
		expect(providerError.artifacts?.abandonedAudits).toEqual(['SECURITY']);
	});

	// Giving up on an audit is not a clean completion, whichever session the run ends on.
	test('audit mode names an unsuccessful ending once it has given up on an audit', async () => {
		const { projectDir, store } = await makeProject('audit-serial-unsuccessful-ending');
		const context = { projectDir, store };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']));
		const fail = async () => {
			const work = await mode.selectWork(context);
			return await mode.processResult(context, {
				events: [],
				exitCode: 1,
				filesModified: [],
				selectedWork: work,
				transcript: '',
			});
		};

		await fail();
		const gaveUpOnFirst = await fail();
		// Audits remain, so the run is not ending yet and nothing is declared.
		expect(gaveUpOnFirst.complete).toBe(false);
		expect(gaveUpOnFirst.unsuccessfulEnding).toBeUndefined();
		await fail();
		const gaveUpOnAll = await fail();
		expect(gaveUpOnAll.complete).toBe(true);
		expect(gaveUpOnAll.unsuccessfulEnding).toEqual({ exitCode: 1, stopReason: 'exit_error' });
		// The same ending is carried by the no-work result a later selection produces.
		const noWork = await mode.selectWork(context);
		expect(noWork.kind).toBe('none');
		const afterTheEnd = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			selectedWork: noWork,
			skipped: true,
			transcript: '',
		});
		expect(afterTheEnd.unsuccessfulEnding).toEqual({ exitCode: 1, stopReason: 'exit_error' });
		expect(afterTheEnd.summary).toContain(
			'gave up after 2 failed attempts: SECURITY, DEAD_CODE',
		);
	});

	// One report file per audit per day: a could-not-run result after a real one must not
	// replace it, and the audit still settles as could-not-run and not as a failed attempt.
	test('audit mode keeps the real report of the day when a later session cannot run', async () => {
		const { projectDir, store } = await makeProject('audit-serial-unavailable-same-day');
		const context = { projectDir, store };
		await store.writeAuditReport('SECURITY', '# SECURITY real report');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));
		const work = await mode.selectWork(context);

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			selectedWork: work,
			structuredResult: {
				auditName: 'SECURITY',
				auditStatus: 'unavailable',
				unavailableReason: 'The fixture directory could not be written.',
			},
			transcript: '',
		});

		const reports = await store.listAuditReports();
		expect(reports).toHaveLength(1);
		const report = await store.readAuditReport(reports[0] ?? '');
		expect(report).toContain('# SECURITY real report');
		expect(report).not.toContain(unavailableMarker);
		expect(result.complete).toBe(true);
		expect(result.unsuccessfulEnding).toBeUndefined();
		expect(result.summary).toStartWith(
			'audit SECURITY could not run (The fixture directory could not be written.); the report already written for it today is real evidence and was kept, so no could-not-run report was written',
		);
		expect(result.summary).toContain('could not run: SECURITY');
		expect(result.artifacts).not.toHaveProperty('failedAttempt');
		expect(result.artifacts).toMatchObject({
			abandonedAudits: [],
			auditFindings: {},
			completedAudits: [],
			missingAudits: [],
			modeFilesCreated: [],
			modeFilesEdited: [],
			perAuditReportPaths: {},
			remainingAudits: [],
		});
		expect(result.artifacts?.unavailableAudits).toHaveLength(1);
	});

	test('audit mode leaves a could-not-run audit off the per-audit finding counts', async () => {
		const { projectDir, store } = await makeProject('audit-serial-unavailable-counts');
		const context = { projectDir, store };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'LIGHTHOUSE']));
		const work = await mode.selectWork(context);

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			selectedWork: work,
			structuredResult: {
				auditFindings: [
					{
						affectedFiles: ['package.json'],
						description:
							'Verified: package.json:1 - no script produces a Lighthouse artifact.',
						severity: 'High',
						spec: 'Add a script that produces logs/lighthouse.json.',
						title: 'No working Lighthouse instrument exists',
					},
				],
				auditName: 'LIGHTHOUSE',
				auditStatus: 'unavailable',
				unavailableReason: 'No script in package.json produces a Lighthouse artifact.',
			},
			transcript: '',
		});

		// The finding is kept and counted for the run; the audit is not credited as performed.
		expect(result.artifacts).toMatchObject({
			auditFindings: {},
			findingsCreated: 1,
			invalidAuditReports: [],
			perAuditFindingTotals: { LIGHTHOUSE: 1 },
		});
		expect(result.summary).toContain('1 finding(s) recorded');
	});

	test('audit mode rejects a result naming an audit the session was not given', async () => {
		const { projectDir, store } = await makeProject('audit-serial-wrong-name');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const work = await mode.selectWork({ projectDir, store });

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					auditName: 'DEAD_CODE',
					auditFindings: [],
					noFindingsJustification:
						'Ran rg for unreferenced exports in cli/src/**/*.ts and confirmed every match is imported by production code.',
					reportMarkdown: '# DEAD_CODE Audit Report',
				},
			},
		);

		// DEAD_CODE is one of the run's audits, but it is not the one this session held.
		expect(result.complete).toBe(false);
		expect(result.artifacts?.invalidAuditReports).toEqual([
			{ auditName: 'DEAD_CODE', reason: 'auditName was not selected' },
		]);
		expect(await store.listAuditReports()).toEqual([]);
		expect((await mode.selectWork({ projectDir, store })).id).toBe('SECURITY');
	});

	test('audit mode records an audit that could not run and leaves it stale', async () => {
		const { projectDir, store } = await makeProject('audit-serial-unavailable');
		const context = { projectDir, store };
		const mode = createModeHandler(plan(projectDir, ['--audit', 'LIGHTHOUSE,SECURITY']));
		const work = await mode.selectWork(context);

		const result = await mode.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
			structuredResult: {
				auditName: 'LIGHTHOUSE',
				auditStatus: 'unavailable',
				unavailableReason: 'No Lighthouse artifact exists under logs/.',
			},
		});

		const [reportName] = await store.listAuditReports();
		const report = await store.readAuditReport(reportName ?? '');
		expect(report).toContain(unavailableMarker);
		expect(report).toContain('No Lighthouse artifact exists under logs/.');
		const freshness = await evaluateAuditReportFreshness(projectDir, 'LIGHTHOUSE', {
			excludedReportMarkers: [unavailableMarker],
		});
		expect(freshness.status).toBe('missing');

		expect(result.complete).toBe(false);
		expect(result.summary).toStartWith(
			'audit LIGHTHOUSE could not run (No Lighthouse artifact exists under logs/.)',
		);
		expect(result.summary).toContain(
			'audit run so far: 0 of 2 audit(s) done, 0 finding(s) (0 new); could not run: LIGHTHOUSE; 1 remain',
		);
		expect(result.artifacts).toMatchObject({
			completedAudits: [],
			invalidAuditReports: [],
			missingAudits: [],
			remainingAudits: ['SECURITY'],
			unavailableAudits: [
				{ auditName: 'LIGHTHOUSE', reason: 'No Lighthouse artifact exists under logs/.' },
			],
		});
		// Settled for this run: the next session gets the next audit, not a retry.
		expect((await mode.selectWork(context)).id).toBe('SECURITY');
	});

	test('audit mode keeps a could-not-run audit selectable by a later audit-all run', async () => {
		const { projectDir, store } = await makeProject('audit-all-unavailable-stays-stale');
		await writeFullHardeningProfile(projectDir);
		const repoRoot = join(projectDir, 'repo-root');
		await mkdir(join(repoRoot, 'audits'), { recursive: true });
		await writeFile(join(repoRoot, 'audits', 'SECURITY.md'), '# Security\n');
		const context = { projectDir, rootDir: repoRoot, store };

		const firstRun = createModeHandler(plan(projectDir, ['--audit-all']));
		const work = await firstRun.selectWork(context);
		const result = await firstRun.processResult(context, {
			events: [],
			exitCode: 0,
			filesModified: [],
			transcript: '',
			selectedWork: work,
			structuredResult: {
				auditName: 'SECURITY',
				auditStatus: 'unavailable',
				unavailableReason: 'The fixture directory could not be written.',
			},
		});

		expect(result.complete).toBe(true);
		expect((await firstRun.selectWork(context)).id).toBe('no-work');
		// A new run starts with nothing settled, and the marked report is not evidence.
		const laterRun = createModeHandler(plan(projectDir, ['--audit-all']));
		expect((await laterRun.selectWork(context)).id).toBe('SECURITY');
	});

	test('audit mode rejects a report whose finding entry is null without crashing', async () => {
		const { projectDir, store } = await makeProject('audit-serial-null-finding');
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const work = await mode.selectWork({ projectDir, store });

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: work,
				structuredResult: {
					auditName: 'SECURITY',
					auditFindings: [null],
					reportMarkdown: '# SECURITY Audit Report',
				},
			},
		);

		const features = await store.listFeatures({ includeAudit: true });
		expect(result.complete).toBe(false);
		expect(result.artifacts?.missingAudits).toEqual(['SECURITY']);
		expect(result.artifacts?.invalidAuditReports).toEqual([
			{
				auditName: 'SECURITY',
				reason: expect.stringContaining('auditFindings[0]: not an object'),
			},
		]);
		// The invalid SECURITY report persisted nothing.
		expect(features.some((feature) => feature.auditSource === 'SECURITY')).toBe(false);
		expect(await store.listAuditReports()).toEqual([]);
	});

	test('audit mode rejects a report whose finding is an empty object instead of fabricating one', async () => {
		const { projectDir, store } = await makeProject('audit-empty-object-finding');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [{}],
					reportMarkdown: '# SECURITY Audit Report',
				},
			},
		);

		const features = await store.listFeatures({ includeAudit: true });
		expect(result.complete).toBe(false);
		expect(features.some((feature) => feature.title === 'Audit finding 1')).toBe(false);
		expect(features.filter((feature) => feature.auditSource !== undefined)).toHaveLength(0);
		const reason = String(
			(result.artifacts?.invalidAuditReports as { reason: string }[])[0]?.reason,
		);
		expect(reason).toContain('missing title');
		expect(reason).toContain('missing spec');
		expect(reason).toContain('missing description');
		// Atomic rejection re-queues the audit for retry.
		expect(result.artifacts?.missingAudits).toEqual(['SECURITY']);
		const reports = await store.listAuditReports();
		expect(reports.some((report) => report.startsWith('SECURITY-'))).toBe(false);
	});

	test('audit mode rejects string and number finding entries', async () => {
		const { projectDir, store } = await makeProject('audit-primitive-findings');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: ['critical bug in auth', 42],
					reportMarkdown: '# SECURITY Audit Report',
				},
			},
		);

		const features = await store.listFeatures({ includeAudit: true });
		expect(result.complete).toBe(false);
		expect(features.filter((feature) => feature.auditSource !== undefined)).toHaveLength(0);
		const reason = String(
			(result.artifacts?.invalidAuditReports as { reason: string }[])[0]?.reason,
		);
		expect(reason).toContain('auditFindings[0]: not an object');
		expect(reason).toContain('auditFindings[1]: not an object');
	});

	test('audit mode rejects an unrecognized severity and accepts the auditSeverity alias', async () => {
		const { projectDir, store } = await makeProject('audit-severity-shapes');
		const mode = createModeHandler(plan(projectDir, ['--audit', 'SECURITY']));

		const rejected = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							title: 'Bad severity',
							description: 'Verified: src/a.ts:1 - issue',
							spec: 'Fix it.',
							severity: 'catastrophic',
							affectedFiles: ['src/a.ts'],
						},
					],
					reportMarkdown: '# SECURITY Audit Report',
				},
			},
		);
		expect(rejected.complete).toBe(false);
		expect(
			String((rejected.artifacts?.invalidAuditReports as { reason: string }[])[0]?.reason),
		).toContain('severity must be Critical, High, Medium, or Low');

		const accepted = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'SECURITY', description: 'Run SECURITY audit' },
				structuredResult: {
					auditFindings: [
						{
							title: 'Alias severity',
							description: 'Verified: src/b.ts:2 - issue',
							spec: 'Fix it.',
							auditSeverity: 'CRITICAL',
							affectedFiles: ['src/b.ts'],
						},
					],
					reportMarkdown: '# SECURITY Audit Report',
				},
			},
		);
		expect(accepted.artifacts?.invalidAuditReports).toEqual([]);
		const features = await store.listFeatures({ includeAudit: true });
		expect(features.find((feature) => feature.title === 'Alias severity')?.auditSeverity).toBe(
			'Critical',
		);
	});

	test('audit mode reruns explicit audit names even when reports exist', async () => {
		const { projectDir, store } = await makeProject('audit-explicit-rerun');
		await store.writeAuditReport(
			'SECURITY',
			'# SECURITY done',
			new Date('2026-05-04T00:00:00Z'),
		);
		const auditPlan = plan(projectDir, ['--audit', 'SECURITY,DEAD_CODE']);
		const mode = createModeHandler(auditPlan);
		const work = await mode.selectWork({ projectDir, store });
		const promptPlan = await mode.buildPromptPlan({ projectDir, store }, work);

		// SECURITY already has a report; naming it explicitly still asks for it to run.
		expect(work.id).toBe('SECURITY');
		expect(work.description).toBe('Run SECURITY audit');
		expect(work.data).toMatchObject({ current: 'SECURITY' });
		expect(promptPlan.variables.auditName).toBe('SECURITY');

		await store.writeAuditReport(
			'DEAD_CODE',
			'# DEAD_CODE done',
			new Date('2026-05-04T00:00:00Z'),
		);
		// A report appearing on disk does not settle a named audit; only this run doing it does.
		const rerun = await mode.selectWork({ projectDir, store });
		expect(rerun.id).toBe('SECURITY');
	});

	test('audit mode discovers audit-all queue from non-reference audit files', async () => {
		const { projectDir, store } = await makeProject('audit-all');
		await writeFullHardeningProfile(projectDir);
		const repoRoot = join(projectDir, 'repo-root');
		await mkdir(join(repoRoot, 'audits'), { recursive: true });
		await writeFile(join(repoRoot, 'audits', 'DEAD_CODE.md'), "---\ntype: 'reference'\n---\n");
		await writeFile(join(repoRoot, 'audits', 'PERFORMANCE.md'), '# Performance\n');
		await writeFile(join(repoRoot, 'audits', 'SECURITY.md'), '# Security\n');

		const mode = createModeHandler(plan(projectDir, ['--audit-all']));
		const context = { projectDir, rootDir: repoRoot, store };
		const first = await mode.selectWork(context);

		// The reference-type DEAD_CODE definition is never queued; the first stale audit is.
		expect(first.id).toBe('PERFORMANCE');
		expect(first.data).toMatchObject({ current: 'PERFORMANCE' });

		await store.writeAuditReport('PERFORMANCE', '# PERFORMANCE done', new Date());
		const second = await mode.selectWork(context);
		expect(second.id).toBe('SECURITY');
	});

	test('audit mode filters audit-all defaults through the inferred local profile', async () => {
		const { projectDir, store } = await makeProject('audit-all-local-profile');
		const repoRoot = join(projectDir, 'repo-root');
		await mkdir(join(repoRoot, 'audits'), { recursive: true });
		await writeFile(join(repoRoot, 'audits', 'PERFORMANCE.md'), '# Performance\n');
		await writeFile(join(repoRoot, 'audits', 'SECURITY.md'), '# Security\n');
		await writeFile(
			join(repoRoot, 'audits', 'audit-profile-mapping.json'),
			`${JSON.stringify({
				rules: [
					{
						audits: ['PERFORMANCE'],
						effect: 'disabled',
						id: 'local-skip-performance',
						match: {
							bucket: ['single_user_local'],
							criticality: ['toy', 'utility'],
							dataSensitivity: ['none', 'low'],
							deployment: ['local'],
							externalIntegrations: ['none', 'read_only'],
						},
					},
				],
				version: 1,
			})}\n`,
		);

		const mode = createModeHandler(plan(projectDir, ['--audit-all']));
		const first = await mode.selectWork({ projectDir, rootDir: repoRoot, store });

		expect(first.id).toBe('SECURITY');
	});

	test('director mode writes normalized structured output', async () => {
		const { projectDir, store } = await makeProject('director-structured');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'director-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
				structuredResult: {
					directorOutput: {
						fleetSummary: {
							totalSuggestions: 99,
							byRisk: { HIGH: 0, LOW: 0, MEDIUM: 0 },
							byType: {},
							crossProjectPatterns: ['old-counts'],
							fleetHealthScore: 87,
						},
						suggestions: [
							{
								confidence: null,
								description: 'Fix one high audit finding.',
								evidence: { high: 1 },
								projectId: 'demo',
								reasoning: 'auditFindings.bySeverity.high=1',
								riskLevel: 'HIGH',
								suggestedArgs: { severity: 'high' },
								suggestedRecipe: 'remediate-audit-findings',
								taskType: 'audit_remediation',
								title: 'High audit finding in demo',
							},
							{
								confidence: null,
								description: 'Refresh required aidd artifacts.',
								evidence: { requiredMissing: 1 },
								projectId: 'demo',
								reasoning: 'priorityHealth.primaryTaskType=artifact_maintenance',
								riskLevel: 'HIGH',
								suggestedArgs: { checkArtifacts: 'true' },
								suggestedRecipe: null,
								taskType: 'artifact_maintenance',
								title: 'Missing required artifact in demo',
							},
						],
					},
				},
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: {
				totalSuggestions: number;
				byRisk: Record<string, number>;
				byType: Record<string, number>;
			};
			suggestions: { projectId: string; taskType: string; riskLevel: string }[];
		};

		expect(result.complete).toBe(true);
		expect(result.summary).toContain('2 suggestion(s)');
		expect(result.artifacts?.outputStatus).toBe('ok');
		expect(output.fleetSummary.totalSuggestions).toBe(2);
		expect(output.fleetSummary.byRisk.HIGH).toBe(2);
		expect(output.fleetSummary.byType.artifact_maintenance).toBe(1);
		expect(output.fleetSummary.byType.audit_remediation).toBe(1);
		expect(output.suggestions[0]).toMatchObject({
			projectId: 'demo',
			taskType: 'audit_remediation',
			riskLevel: 'HIGH',
		});
	});

	test('director mode validates backend-written output file', async () => {
		const { projectDir, store } = await makeProject('director-file');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'director-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		await writeFile(
			outputPath,
			JSON.stringify({
				fleetSummary: {
					totalSuggestions: 0,
					byRisk: {},
					byType: {},
					crossProjectPatterns: [],
				},
				suggestions: [],
			}),
		);
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [outputPath],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: { totalSuggestions: number };
		};
		expect(result.complete).toBe(true);
		expect(result.summary).toContain('0 suggestion(s)');
		expect(result.artifacts?.outputStatus).toBe('ok');
		expect(result.artifacts?.totalSuggestions).toBe(0);
		expect(output.fleetSummary.totalSuggestions).toBe(0);
	});

	test('director mode prefers the written file over an empty AIDD_RESULT marker', async () => {
		const { projectDir, store } = await makeProject('director-file-wins');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'director-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		// The model wrote real suggestions to the file (the primary contract)...
		await writeFile(
			outputPath,
			JSON.stringify({
				fleetSummary: {
					totalSuggestions: 2,
					byRisk: { HIGH: 1, LOW: 0, MEDIUM: 1 },
					byType: {},
					crossProjectPatterns: ['fleet-wide-artifact-staleness'],
					fleetHealthScore: 30,
				},
				suggestions: [
					{
						confidence: null,
						description: 'Refresh required aidd artifacts.',
						evidence: { requiredMissing: 1 },
						projectId: 'demo-app',
						reasoning: 'artifact_maintenance rank 1',
						riskLevel: 'HIGH',
						suggestedArgs: null,
						suggestedRecipe: 'reconcile-project-artifacts',
						taskType: 'artifact_maintenance',
						title: 'demo-app: reconcile aidd artifacts',
					},
					{
						confidence: null,
						description: 'Resolve the top remediation item.',
						evidence: {},
						projectId: 'demo-app',
						reasoning: 'remediation_backlog rank 19',
						riskLevel: 'MEDIUM',
						suggestedArgs: { filterBy: 'id', filterValue: 'rem-1' },
						suggestedRecipe: 'audit-all',
						taskType: 'remediation_backlog',
						title: 'demo-app: resolve "rem-1"',
					},
				],
			}),
		);
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		// ...but the AIDD_RESULT marker echoed an empty directorOutput (the regression that
		// silently dropped every suggestion). The written file must win.
		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [outputPath],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
				structuredResult: {
					directorOutput: {
						fleetSummary: {
							totalSuggestions: 0,
							byRisk: { HIGH: 0, LOW: 0, MEDIUM: 0 },
							byType: {},
							crossProjectPatterns: ['fleet-wide-artifact-staleness'],
							fleetHealthScore: 30,
						},
						suggestions: [],
					},
				},
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: { totalSuggestions: number };
			suggestions: { taskType: string }[];
		};
		expect(result.complete).toBe(true);
		expect(result.artifacts?.outputStatus).toBe('ok');
		expect(output.suggestions).toHaveLength(2);
		expect(output.fleetSummary.totalSuggestions).toBe(2);
		expect(output.suggestions.map((s) => s.taskType).sort()).toEqual([
			'artifact_maintenance',
			'remediation_backlog',
		]);
	});

	test('director mode reads the file when the marker is a bare completion signal', async () => {
		const { projectDir, store } = await makeProject('director-completion-marker');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'director-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		await writeFile(
			outputPath,
			JSON.stringify({
				fleetSummary: {
					totalSuggestions: 1,
					byRisk: { HIGH: 1, LOW: 0, MEDIUM: 0 },
					byType: {},
					crossProjectPatterns: [],
					fleetHealthScore: 42,
				},
				suggestions: [
					{
						confidence: null,
						description: 'Refresh required aidd artifacts.',
						evidence: { requiredMissing: 1 },
						projectId: 'demo-app',
						reasoning: 'artifact_maintenance rank 1',
						riskLevel: 'HIGH',
						suggestedArgs: null,
						suggestedRecipe: 'reconcile-project-artifacts',
						taskType: 'artifact_maintenance',
						title: 'demo-app: reconcile aidd artifacts',
					},
				],
			}),
		);
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [outputPath],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
				structuredResult: { directorOutputWritten: true },
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: { totalSuggestions: number };
		};
		expect(result.complete).toBe(true);
		expect(result.artifacts?.outputStatus).toBe('ok');
		expect(output.fleetSummary.totalSuggestions).toBe(1);
	});

	test('director mode reports failure when output file is missing', async () => {
		const { projectDir, store } = await makeProject('director-missing');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'missing-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: { crossProjectPatterns: string[]; totalSuggestions: number };
		};
		expect(result.complete).toBe(false);
		expect(result.summary).toContain('missing');
		expect(result.artifacts?.outputStatus).toBe('missing');
		expect(output.fleetSummary.totalSuggestions).toBe(0);
		expect(output.fleetSummary.crossProjectPatterns).toEqual(['director_output_missing']);
	});

	test('director mode reports failure when output file is invalid JSON', async () => {
		const { projectDir, store } = await makeProject('director-invalid');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'invalid-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		await writeFile(outputPath, '{ not valid json');
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: { crossProjectPatterns: string[]; totalSuggestions: number };
		};
		expect(result.complete).toBe(false);
		expect(result.summary).toContain('invalid');
		expect(result.artifacts?.outputStatus).toBe('invalid');
		expect(output.fleetSummary.totalSuggestions).toBe(0);
		expect(output.fleetSummary.crossProjectPatterns).toEqual(['director_output_invalid']);
	});

	test('director mode deduplicates suggestions by projectId + taskType', async () => {
		const { projectDir, store } = await makeProject('director-dedup');
		const fleetSummary = join(projectDir, '.aidd', 'fleet-summary.json');
		const outputPath = join(projectDir, '.aidd', 'director-output.json');
		await writeFile(fleetSummary, JSON.stringify({ projects: [] }));
		const mode = createModeHandler(
			plan(projectDir, [
				'--director',
				'--fleet-summary',
				fleetSummary,
				'--director-output',
				outputPath,
			]),
		);

		const result = await mode.processResult(
			{ projectDir, store },
			{
				events: [],
				exitCode: 0,
				filesModified: [],
				transcript: '',
				selectedWork: { id: 'director', description: 'coordinate' },
				structuredResult: {
					directorOutput: {
						fleetSummary: {
							totalSuggestions: 6,
							byRisk: { HIGH: 0, LOW: 0, MEDIUM: 6 },
							byType: {},
							crossProjectPatterns: [],
						},
						suggestions: [
							{
								description: 'd',
								evidence: {},
								projectId: 'proj-a',
								reasoning: 'r',
								riskLevel: 'MEDIUM',
								taskType: 'audit_remediation',
								title: 'First',
							},
							{
								description: 'd',
								evidence: {},
								projectId: 'proj-a',
								reasoning: 'r',
								riskLevel: 'HIGH',
								taskType: 'audit_remediation',
								title: 'Duplicate',
							},
							{
								description: 'd',
								evidence: {},
								projectId: 'proj-a',
								reasoning: 'r',
								riskLevel: 'LOW',
								taskType: 'dependency_hygiene',
								title: 'Different type',
							},
							{
								description: 'd',
								evidence: {},
								projectId: 'proj-b',
								reasoning: 'r',
								riskLevel: 'MEDIUM',
								taskType: 'audit_remediation',
								title: 'Different project',
							},
							{
								description: 'd',
								evidence: {},
								projectId: null,
								reasoning: 'r',
								riskLevel: 'LOW',
								taskType: 'stale_project',
								title: 'Fleet-wide first',
							},
							{
								description: 'd',
								evidence: {},
								projectId: null,
								reasoning: 'r',
								riskLevel: 'LOW',
								taskType: 'stale_project',
								title: 'Fleet-wide dup',
							},
						],
					},
				},
			},
		);

		const output = JSON.parse(await readFile(outputPath, 'utf8')) as {
			fleetSummary: { totalSuggestions: number };
			suggestions: { projectId: null | string; taskType: string; title: string }[];
		};

		expect(result.complete).toBe(true);
		expect(output.suggestions).toHaveLength(4);
		expect(output.suggestions.map((s) => s.title).sort()).toEqual(
			['Different project', 'Different type', 'Fleet-wide first', 'First'].sort(),
		);
		expect(output.fleetSummary.totalSuggestions).toBe(4);
	});

	// The compiler renders whatever graph the mode attaches, so the mode is the layer that decides
	// whether the agent gets a real neighborhood or nothing. Assert the attachment, not just the
	// rendering — including the reverse edges, which the on-disk metadata never stores.
	test('coding mode attaches the selected feature dependency graph to the prompt plan', async () => {
		const { projectDir, store } = await makeProject('coding-dependency-graph');
		await store.writeFeature({ id: 'db-schema', passes: true, status: 'completed' });
		await store.writeFeature({
			dependencies: ['db-schema'],
			id: 'api-routes',
			passes: false,
			status: 'in_progress',
		});
		await store.writeFeature({
			dependencies: ['api-routes'],
			id: 'admin-ui',
			passes: false,
			status: 'backlog',
		});

		const promptPlan = await createModeHandler(plan(projectDir)).buildPromptPlan(
			{ projectDir, store },
			{ description: 'API routes', id: 'api-routes', kind: 'feature' },
		);
		const graph = featureNeighborhoodSchema.parse(promptPlan.variables.featureGraph);

		expect(promptPlan.variables.selectedFeatureId).toBe('api-routes');
		expect(graph.requires.map((node) => [node.id, node.passes])).toEqual([['db-schema', true]]);
		expect(graph.requiredBy.map((node) => node.id)).toEqual(['admin-ui']);
		expect(graph.blockedBy).toEqual([]);
	});

	test('coding mode attaches no graph for non-feature work', async () => {
		const { projectDir, store } = await makeProject('coding-graph-non-feature');
		const promptPlan = await createModeHandler(plan(projectDir)).buildPromptPlan(
			{ projectDir, store },
			{ description: 'nothing to do', id: 'no-work', kind: 'none' },
		);

		expect(promptPlan.variables.featureGraph).toBeUndefined();
	});

	// An audit has no selected feature, so it gets whole-project fan-in instead — the blast-radius
	// evidence it needs to justify a severity. Audit findings are features too and must be counted.
	test('audit mode attaches whole-project dependency topology to the prompt plan', async () => {
		const { projectDir, store } = await makeProject('audit-dependency-topology');
		await store.writeFeature({
			affectedFiles: ['src/db/schema.ts'],
			id: 'db-schema',
			passes: true,
			status: 'completed',
		});
		await store.writeFeature({ dependencies: ['db-schema'], id: 'api-routes' });
		await store.writeFeature({
			auditSource: 'SECURITY',
			dependencies: ['db-schema'],
			id: 'audit-security-1700000000-injection',
		});

		const promptPlan = await createModeHandler(
			plan(projectDir, ['--audit', 'SECURITY']),
		).buildPromptPlan(
			{ projectDir, store },
			{ description: 'Run SECURITY audit', id: 'SECURITY', kind: 'generic' },
		);
		const topology = featureDependencyTopologySchema.parse(
			promptPlan.variables.featureTopology,
		);

		expect(topology.featureCount).toBe(3);
		expect(topology.hubs).toHaveLength(1);
		expect(topology.hubs[0]?.id).toBe('db-schema');
		expect(topology.hubs[0]?.dependents).toEqual([
			'api-routes',
			'audit-security-1700000000-injection',
		]);
		expect(topology.hubs[0]?.affectedFiles).toEqual(['src/db/schema.ts']);
		expect(topology.cycles).toEqual([]);
		expect(topology.dangling).toEqual([]);
	});
});
