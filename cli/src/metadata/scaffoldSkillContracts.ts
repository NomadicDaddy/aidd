import type { SkillDefinition } from 'aidd-shared/skills/catalog';

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { pathExists } from './scaffoldFs.ts';
import { stageCopies, type StagedCopy, type StagedReferences } from './staged-references.ts';

// Contracts a skill run reads at runtime, resolved from the invoked skill's frontmatter (plus the
// invoked skill's own directory when it carries support files). Staged into the project `.aidd/`
// so a sandboxed agent can read them locally instead of reaching outside the project for
// `<aidd-root>/skills/...`, `<aidd-root>/audits/...`, or the skill's own sidecar files.
export interface SkillContractDeps {
	/** Skill ids whose whole directory is staged `skills/<id>/` -> `.aidd/skills/<id>/` (declared contracts + the invoked skill itself when it has support files). */
	contracts: string[];
	/** aidd-root-relative files: `<rootDir>/<ref>` -> `.aidd/<ref>`. */
	references: string[];
	/** Spernakit-root-relative files: `<spernakitRoot>/<ref>` -> `.aidd/<ref>` (staged only when a spernakit root is configured). */
	spernakitReferences: string[];
}

// Collect the dependencies to stage for an invoked skill: its declared contracts/references plus
// its own directory when it ships support files (sidecars, templates, source docs) that the
// compiled directive points at under `.aidd/skills/<id>/`. Returns undefined when there is nothing
// to stage so scaffolding can skip the pass entirely.
export function skillContractDeps(skill: SkillDefinition): SkillContractDeps | undefined {
	const contracts = [...(skill.contracts ?? [])];
	// The invoked skill's own sidecar files live in its skill directory, which is outside a foreign
	// sandbox. Stage that directory too (deduped) so the directive's `.aidd/skills/<id>/` support
	// paths resolve locally.
	if (skill.supportPaths.length > 0 && !contracts.includes(skill.id)) contracts.push(skill.id);
	if (!contracts.length && !skill.references?.length && !skill.spernakitReferences?.length) {
		return undefined;
	}
	return {
		contracts,
		references: skill.references ?? [],
		spernakitReferences: skill.spernakitReferences ?? [],
	};
}

// Stage the invoked skill's contract dependencies into the project `.aidd/`. A skill run is
// sandboxed to its project directory, so a body reference like `<aidd-root>/skills/humanize-docs/
// SKILL.md` (outside the project) is unreadable; copying the referenced skills and files into
// `.aidd/skills/` and `.aidd/<ref>` gives the agent a local, in-sandbox copy. Targets are always
// under `.aidd/`, which is inside the write-allowlist for metadata-only runs, so no allowsTarget
// gate is needed here (mirrors copyCommonModules/copyAuditFiles). Declared sources are required:
// reject missing or unreadable contracts before launching an agent that would have to guess.
// What staging writes and which of it the run's commits must leave alone: see staged-references.ts.
export async function copySkillContracts(
	deps: SkillContractDeps | undefined,
	rootDir: string,
	aiddDir: string,
	spernakitRoot: string | undefined,
	dataDir: string | undefined,
): Promise<StagedReferences | undefined> {
	if (!deps) return undefined;
	const copies: StagedCopy[] = [];
	for (const id of deps.contracts) {
		const source = await resolveSkillDir(rootDir, dataDir, id);
		if (!source) {
			throw new Error(
				`Required skill contract '${id}' not found; cannot stage .aidd/skills/`,
			);
		}
		const definition = await readFile(join(source, 'SKILL.md'), 'utf8');
		if (!definition.trim()) throw new Error(`Required skill contract '${id}' is empty`);
		copies.push(...(await treeCopies(source, join(aiddDir, 'skills', id))));
	}
	copies.push(...(await referenceCopies('aidd', rootDir, aiddDir, deps.references)));
	// Spernakit-root refs (e.g. docs/template/STACK.md) only stage when a spernakit root is
	// configured; a project's spernakit init script is the marker (its parent dir is the root).
	// Without a configured root there is nothing to copy and the skill's `<spernakit-root>`
	// fallback applies, so the missing-source warning is suppressed in that case.
	if (spernakitRoot) {
		copies.push(
			...(await referenceCopies(
				'spernakit',
				spernakitRoot,
				aiddDir,
				deps.spernakitReferences,
			)),
		);
	}
	// aiddDir is always the project's own .aidd (metadataPath), so its parent is the project.
	return await stageCopies(dirname(aiddDir), copies);
}

// A contract skill id may resolve to a bundled skill (`<rootDir>/skills/<id>`) or an imported one
// (`<dataDir>/skills/<id>`); check both so imported skills stage correctly.
async function resolveSkillDir(
	rootDir: string,
	dataDir: string | undefined,
	id: string,
): Promise<string | undefined> {
	const bundled = join(rootDir, 'skills', id);
	if (await pathExists(bundled)) return bundled;
	if (dataDir) {
		const imported = join(dataDir, 'skills', id);
		if (await pathExists(imported)) return imported;
	}
	return undefined;
}

async function treeCopies(sourceDir: string, targetDir: string): Promise<StagedCopy[]> {
	const copies: StagedCopy[] = [];
	for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
		const source = join(sourceDir, entry.name);
		const target = join(targetDir, entry.name);
		if (entry.isDirectory()) copies.push(...(await treeCopies(source, target)));
		else if (entry.isFile()) copies.push({ source, target });
	}
	return copies;
}

async function referenceCopies(
	kind: 'aidd' | 'spernakit',
	sourceRoot: string,
	aiddDir: string,
	references: string[],
): Promise<StagedCopy[]> {
	const copies: StagedCopy[] = [];
	for (const ref of references) {
		const source = join(sourceRoot, ref);
		if (!(await pathExists(source))) {
			throw new Error(
				`Required skill ${kind}-reference '${ref}' not found; cannot stage .aidd/`,
			);
		}
		// Check readability even when an old staged copy exists; never silently reuse that copy.
		await readFile(source);
		copies.push({ source, target: join(aiddDir, ref) });
	}
	return copies;
}
