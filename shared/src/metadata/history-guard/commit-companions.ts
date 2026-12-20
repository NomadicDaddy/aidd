import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { installHook } from './install-hook.ts';

/**
 * The git hooks the guard-only pre-commit depends on git running later in the same commit.
 *
 * Git for Windows reads a hook killed by a signal as a pass, so a pre-commit stopped mid-guard let
 * its commit through. Smokestack's pre-commit therefore writes the leak guard's verdict once the
 * guard has finished, and its commit-msg refuses a commit without one (Phillip's Yes #107681). A
 * project guarded by ensureHistoryGuard that gets the pre-commit and not commit-msg writes the
 * verdict and never reads it, so a killed pre-commit still lets its commit through.
 *
 * check:hook-parity holds this list to the pinned hooks git runs after pre-commit that read what
 * the guard-only pre-commit writes in the git directory, both ways. Nothing loads these hooks by
 * path, because git runs them, so the guard-file list cannot see them.
 */
export const COMMIT_COMPANIONS = ['commit-msg'];

/**
 * What the guard-only pre-commit and commit-msg share: the git-directory file the verdict is kept
 * in. A pre-commit without it writes no verdict, and a commit-msg with it is smokestack's.
 * check:hook-parity holds the pinned guard-only pre-commit and every companion to this exact text,
 * so a verdict renamed in smokestack's hooks fails there rather than silently installing nothing.
 */
export const COMMIT_VERDICT = 'git rev-parse --git-path leak-guard-verdict';

/**
 * The installed commit hook's text; '' when there is none, null when it can't be read. Only a
 * missing file counts as none: Bun.file().exists() also says false for a directory, which would
 * pass an unreadable hook off as an absent one.
 */
async function readCommitHook(path: string): Promise<null | string> {
	try {
		return await readFile(path, 'utf8');
	} catch (error) {
		return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? '' : null;
	}
}

/**
 * Install the companions beside a commit hook that writes the verdict, from `source` into
 * `hooksRel`. Returns 'foreign-hook' when a companion of that name that isn't ours is already there,
 * which is left as it is, and 'skipped' for an incomplete install: the commit hook could not be
 * read, the source lacks a companion, or a write or stage failed. Like the rest of
 * ensureHistoryGuard it never throws, since its callers (scaffold and import) don't catch.
 *
 * Nothing is installed beside a pre-commit that writes no verdict: the installer keeps an existing
 * pre-commit, which may be an older one, and a commit-msg reading a verdict nobody writes refuses
 * every commit. The fleet sync, which owns upgrades, brings both hooks up together.
 */
export async function installCommitCompanions(
	projectDir: string,
	source: string,
	hooksRel: string,
	commitHook: string,
): Promise<'foreign-hook' | 'installed' | 'skipped'> {
	const preCommit = await readCommitHook(join(projectDir, hooksRel, commitHook));
	if (preCommit === null) return 'skipped';
	if (!preCommit.includes(COMMIT_VERDICT)) return 'installed';
	for (const hook of COMMIT_COMPANIONS) {
		const outcome = await installHook(projectDir, source, hooksRel, {
			guards: [],
			hook,
			keepExisting: true,
			markers: [COMMIT_VERDICT],
			sourceFile: hook,
		});
		if (outcome === 'foreign-hook') return outcome;
		// A pre-commit that writes the verdict needs its reader: without it the install is incomplete.
		if (outcome === 'no-source' || outcome === 'skipped') return 'skipped';
	}
	return 'installed';
}
