import { mkdir } from 'node:fs/promises';
import { dirname, relative } from 'node:path';

import type { RepoLayout } from './staged-reference-git.ts';

import { copyFileWithRetry } from './scaffoldCommon.ts';
import { excludeStagedReferences } from './staged-reference-exclude.ts';
import { pendingPaths, repoLayout, trackedPaths, visibleTargets } from './staged-reference-git.ts';

// Staging skill references so a run's own commits never take them in
// (runs-never-commit-staged-skill-references). Layer 1 keeps the copies out of `git add`: each one
// the repository doesn't track goes into the managed block of its own info/exclude, and staging is
// refused, before the agent starts, if the project's effective ignore rules would still show any of
// them. A reference the repository tracks is left exactly as tracked and isn't overwritten. Layer
// 2, the guard on the run's commits, reads `guarded` (staged-reference-guard.ts).

export interface StagedCopy {
	source: string;
	target: string;
}

export interface StagedReferences {
	/** Repository-relative paths a run's commits must not add, change or delete: every copy aidd
	 * wrote, plus each tracked reference with an edit pending in the working tree or index. */
	guarded: string[];
	/** The repository these paths belong to, or undefined when the project had none when staged. */
	root: string | undefined;
	/** Repository-relative paths aidd wrote this staging. */
	staged: string[];
	/** Every reference target, project-relative, so they can be protected again in another
	 * repository (protectInFinalRepository). */
	targets: string[];
}

/**
 * Copies `copies` into the project, keeping each one aidd writes out of the repository's commits.
 * In a project with no repository yet, it copies them all and nothing excludes them until
 * protectInFinalRepository runs.
 * @throws {Error} When the project's ignore rules would still show a copy to `git add`.
 */
export async function stageCopies(
	projectDir: string,
	copies: StagedCopy[],
): Promise<StagedReferences> {
	const targets = copies.map((copy) => projectRelative(projectDir, copy.target));
	const layout = await repoLayout(projectDir);
	if (layout === undefined) {
		for (const copy of copies) await copyOne(copy);
		const sorted = [...targets].sort();
		return { guarded: sorted, root: undefined, staged: sorted, targets };
	}
	const { references, tracked } = await protectTargets(layout, targets);
	for (const copy of copies) {
		if (!tracked.has(projectRelative(projectDir, copy.target))) await copyOne(copy);
	}
	return references;
}

/**
 * Binds staged references to the repository the run will commit into. Git init after scaffolding
 * can create one where there was none, or a new root inside an enclosing checkout, so whenever the
 * project's repository root is not the one the references were staged against, they are excluded,
 * checked and guarded again there before dispatch.
 * @throws {Error} When that repository's ignore rules would still show a copy to `git add`.
 */
export async function protectInFinalRepository(
	projectDir: string,
	references: StagedReferences | undefined,
): Promise<StagedReferences | undefined> {
	if (references === undefined) return undefined;
	const layout = await repoLayout(projectDir);
	if (layout === undefined || layout.root === references.root) return references;
	return (await protectTargets(layout, references.targets)).references;
}

/**
 * Excludes every target the repository doesn't track, refuses if its ignore rules would still show
 * one, and returns the guarded paths with the project-relative targets the repository tracks.
 */
async function protectTargets(
	layout: RepoLayout,
	targets: string[],
): Promise<{ references: StagedReferences; tracked: Set<string> }> {
	const located = targets.map((target) => ({ repoPath: `${layout.prefix}${target}`, target }));
	const trackedRepoPaths = await trackedPaths(
		layout.root,
		located.map(({ repoPath }) => repoPath),
	);
	const staged = located
		.filter(({ repoPath }) => !trackedRepoPaths.has(repoPath))
		.map(({ repoPath }) => repoPath)
		.sort();
	await protectStaged(layout, staged);
	for (const path of trackedRepoPaths) {
		console.log(
			`[staged-references] ${path} is tracked by the repository; its copy is used as is`,
		);
	}
	const pending = await pendingPaths(layout.root, [...trackedRepoPaths]);
	const tracked = new Set(
		located
			.filter(({ repoPath }) => trackedRepoPaths.has(repoPath))
			.map(({ target }) => target),
	);
	const guarded = [...new Set([...staged, ...pending])].sort();
	return { references: { guarded, root: layout.root, staged, targets }, tracked };
}

/** Exclude the staged paths, then refuse if the repository's ignore rules would still show one. */
async function protectStaged(layout: RepoLayout, staged: string[]): Promise<void> {
	await excludeStagedReferences(layout, staged);
	const visible = await visibleTargets(layout.root, staged);
	if (visible.length === 0) return;
	const named = visible
		.map(({ path, rule }) => (rule === '' ? path : `${path} (shown by ${rule})`))
		.join(', ');
	throw new Error(
		`Staging refused: the project's ignore rules would let \`git add\` take staged skill references: ${named}. Remove the rule that shows them, then start again.`,
	);
}

function projectRelative(projectDir: string, target: string): string {
	return relative(projectDir, target).replaceAll('\\', '/');
}

async function copyOne({ source, target }: StagedCopy): Promise<void> {
	await mkdir(dirname(target), { recursive: true });
	await copyFileWithRetry(source, target);
}
