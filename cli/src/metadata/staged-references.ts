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
	/** Repository-relative paths aidd wrote this staging. */
	staged: string[];
	/** The project had no repository when it was staged, so nothing excluded these yet; once one
	 * exists (initGitAfterScaffold), protectAfterInit protects them before dispatch. */
	unprotected?: true;
}

/**
 * Copies `copies` into the project, keeping each one aidd writes out of the repository's commits.
 * In a project with no repository yet, it copies them and returns them unprotected, project-relative.
 * @throws {Error} When the project's ignore rules would still show a copy to `git add`.
 */
export async function stageCopies(
	projectDir: string,
	copies: StagedCopy[],
): Promise<StagedReferences> {
	const layout = await repoLayout(projectDir);
	if (layout === undefined) {
		for (const copy of copies) await copyOne(copy);
		const staged = copies.map((copy) => projectRelative(projectDir, copy.target)).sort();
		return { guarded: staged, staged, unprotected: true };
	}
	const located = copies.map((copy) => ({
		copy,
		repoPath: `${layout.prefix}${projectRelative(projectDir, copy.target)}`,
	}));
	const tracked = await trackedPaths(
		layout.root,
		located.map(({ repoPath }) => repoPath),
	);
	const untracked = located.filter(({ repoPath }) => !tracked.has(repoPath));
	const staged = untracked.map(({ repoPath }) => repoPath);
	await protectStaged(layout, staged);
	for (const { copy } of untracked) await copyOne(copy);
	for (const path of tracked) {
		console.log(
			`[staged-references] ${path} is tracked by the repository; its copy is used as is`,
		);
	}
	const pending = await pendingPaths(layout.root, [...tracked]);
	return { guarded: [...new Set([...staged, ...pending])].sort(), staged: [...staged].sort() };
}

/**
 * Protects references staged before the project had a repository, now that it has one: the same
 * exclusion and visibility check as staging, run before dispatch.
 * @throws {Error} When the new repository's ignore rules would still show a copy to `git add`.
 */
export async function protectAfterInit(
	projectDir: string,
	references: StagedReferences | undefined,
): Promise<StagedReferences | undefined> {
	if (references?.unprotected !== true) return references;
	const layout = await repoLayout(projectDir);
	if (layout === undefined) return references;
	await protectStaged(layout, references.staged);
	return { guarded: references.guarded, staged: references.staged };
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
