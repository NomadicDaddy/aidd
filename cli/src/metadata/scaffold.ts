import type { ResolvedConfig } from 'aidd-shared/config';
import type { RunPlan } from 'aidd-shared/plan/types';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { isPathAllowlisted } from 'aidd-shared/pipeline/writeAllowlist';
import { cp, mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import type { StagedReferences } from './staged-references.ts';

import { initGitAfterScaffold } from './git.ts';
import { copyCommonModules } from './scaffoldCommon.ts';
import { pathExists } from './scaffoldFs.ts';
import { copyScaffoldFiles } from './scaffoldRoot.ts';
import { copySkillContracts, type SkillContractDeps } from './scaffoldSkillContracts.ts';
import { protectInFinalRepository } from './staged-references.ts';

export type { SkillContractDeps } from './scaffoldSkillContracts.ts';

export interface ScaffoldOptions {
	/** Imported-skill catalog root (`web.dataDir`); lets contract staging resolve imported skills, not just bundled ones. */
	dataDir?: string;
	/**
	 * False skips the scaffold's blueprint seeds (project.md, project-structure.md, CHANGELOG.md, and
	 * the initializer's root contract). A run seeds them for its agent to fill in; `aidd stage` must
	 * not, because a placeholder makes a missing artifact look present.
	 */
	seedBlueprint?: boolean;
	skillContracts?: SkillContractDeps;
	/** Spernakit install root (parent of the configured init script); resolves a skill's spernakit-references. */
	spernakitRoot?: string;
}

/**
 * The scaffold options a run derives from its config, shared by the run itself and `aidd stage`
 * so staging without a run fills .aidd/ with exactly what a run would. The configured shared dirs
 * and files are not among them: only a run copies those, with copySharedInputs.
 */
export function scaffoldOptionsFor(
	config: ResolvedConfig,
	skillContracts: SkillContractDeps | undefined,
): ScaffoldOptions {
	// spernakitRoot = parent of the configured init script (the sole spernakit marker); it resolves
	// a skill's spernakit-references.
	const initScript = config.web.spernakitInitScript;
	return {
		...(config.web.dataDir ? { dataDir: config.web.dataDir } : {}),
		...(skillContracts !== undefined ? { skillContracts } : {}),
		...(initScript ? { spernakitRoot: dirname(initScript) } : {}),
	};
}

/**
 * Git-init a fresh project when the plan asks for it (never for an audit), then bind the staged
 * skill references to the repository the run commits into, so the run never dispatches with them
 * unprotected.
 */
export async function initGitAndProtectStaged(
	plan: RunPlan,
	staged: StagedReferences | undefined,
): Promise<StagedReferences | undefined> {
	if (plan.initGitAfterScaffold && plan.mode !== 'audit') {
		await initGitAfterScaffold(plan.projectDir, plan.writeAllowlist);
	}
	return await protectInFinalRepository(plan.projectDir, staged);
}

export async function scaffoldProjectAssets(
	plan: RunPlan,
	rootDir: string,
	options: ScaffoldOptions = {},
): Promise<StagedReferences | undefined> {
	const projectDir = plan.projectDir;
	const aiddDir = metadataPath(projectDir);
	// The Bun/Node root contract (package.json, eslint.config.js, frontend/)
	// belongs to the fresh lane only. Onboarding/coding/audit/role/directive runs — which can
	// target an ingested foreign codebase (e.g. a Flask app with no package.json) — must never
	// install root scaffold, or they contaminate that project's root. Only the initializer phase
	// writes the root contract; .aidd-internal installs still run for every mode.
	const isInitializer = plan.prompt.phase === 'initializer';
	// The backend write guard only reverts what the agent writes; scaffold writes happen
	// before any iteration, so they must honor plan.writeAllowlist themselves or a
	// metadata-only run (e.g. project-intake on a non-Node codebase) fails on aidd's own
	// root scaffold before the agent ever starts. This is defense-in-depth on top of the phase gate.
	const allowsTarget = (relativeTarget: string): boolean =>
		plan.writeAllowlist === undefined || isPathAllowlisted(relativeTarget, plan.writeAllowlist);

	if (options.seedBlueprint !== false) {
		await copyScaffoldFiles(rootDir, projectDir, aiddDir, allowsTarget, isInitializer);
	}
	await copyCommonModules(rootDir, aiddDir);
	await copyAuditFiles(plan, rootDir, aiddDir);
	const stagedReferences = await copySkillContracts(
		options.skillContracts,
		rootDir,
		aiddDir,
		options.spernakitRoot,
		options.dataDir,
	);
	await copySpecFile(plan, aiddDir);
	return stagedReferences;
}

async function copySpecFile(plan: RunPlan, aiddDir: string): Promise<void> {
	if (plan.prompt.phase !== 'initializer') return;
	const specSource = plan.scope.specFile;
	if (!specSource) return;
	if (!(await pathExists(specSource))) return;
	await mkdir(aiddDir, { recursive: true });
	const target = join(aiddDir, 'spec.md');
	if (sameResolvedPath(specSource, target)) return;
	await cp(specSource, target, { dereference: true, force: true });
}

async function copyAuditFiles(plan: RunPlan, rootDir: string, aiddDir: string): Promise<void> {
	if (!plan.audit) return;
	const auditsSource = join(rootDir, 'audits');
	if (!(await pathExists(auditsSource))) return;
	const target = join(aiddDir, 'audits');
	await mkdir(target, { recursive: true });

	const allAuditFiles = (await readdir(auditsSource)).filter((entry) => entry.endsWith('.md'));
	const referenceFiles = await filterReferenceAudits(auditsSource, allAuditFiles);
	const namesToCopy = await chooseAuditFiles(plan, auditsSource, allAuditFiles);
	const filesToCopy = new Set<string>([...referenceFiles, ...namesToCopy]);

	for (const file of filesToCopy) {
		await cp(join(auditsSource, file), join(target, file), { force: true });
	}
}

async function chooseAuditFiles(
	plan: RunPlan,
	auditsSource: string,
	allAuditFiles: string[],
): Promise<string[]> {
	const auditPlan = plan.audit;
	if (!auditPlan) return [];
	if (auditPlan.runAll) {
		const referenceFiles = new Set(await filterReferenceAudits(auditsSource, allAuditFiles));
		return allAuditFiles.filter((file) => !referenceFiles.has(file));
	}
	return auditPlan.names.map((name) => `${name}.md`);
}

async function filterReferenceAudits(auditsSource: string, files: string[]): Promise<string[]> {
	const result: string[] = [];
	for (const file of files) {
		const body = await readFile(join(auditsSource, file), 'utf8');
		if (/^type:\s*['"]?reference['"]?\s*$/m.test(body)) result.push(file);
	}
	return result;
}

function sameResolvedPath(left: string, right: string): boolean {
	const resolvedLeft = resolve(left);
	const resolvedRight = resolve(right);
	if (process.platform === 'win32') {
		return resolvedLeft.toLowerCase() === resolvedRight.toLowerCase();
	}
	return resolvedLeft === resolvedRight;
}
