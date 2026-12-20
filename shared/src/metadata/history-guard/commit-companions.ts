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
 */
const VERDICT = 'git rev-parse --git-path leak-guard-verdict';

/**
 * Install the companions beside a commit hook that writes the verdict, from `source` into
 * `hooksRel`. Returns 'foreign-hook' when a companion of that name that isn't ours is already there,
 * which is left as it is, and 'skipped' when a write or stage failed.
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
	const preCommit = Bun.file(join(projectDir, hooksRel, commitHook));
	if (!(await preCommit.exists()) || !(await preCommit.text()).includes(VERDICT))
		return 'installed';
	for (const hook of COMMIT_COMPANIONS) {
		const outcome = await installHook(projectDir, source, hooksRel, {
			guards: [],
			hook,
			keepExisting: true,
			markers: [VERDICT],
			sourceFile: hook,
		});
		if (outcome === 'foreign-hook' || outcome === 'skipped') return outcome;
	}
	return 'installed';
}
