import { chmod, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { entryAt } from '../../git/owned-git-file.ts';
import { gitExecutable } from '../../lib/executables.ts';
import { buildProjectCommandEnv } from '../../subprocess-env.ts';
import { hooksFolderInside, planGuards, writeEntry } from './guard-entries.ts';

// The mechanics of putting one hook into a project: what a hook is made of (HookSpec), how git
// is invoked, and the copy-then-stage sequence itself. Split out of ../history-guard.ts, which
// keeps the policy — which repositories may be guarded at all, and which hooks they get.

interface HookSpec {
	/** Bodies the wrapper sources; each must be delivered with it or the hook fails on first run. */
	guards: string[];
	/** Name the hook takes in the hooks folder, which is what `core.hooksPath` makes git run. */
	hook: string;
	/**
	 * Deliver this hook only where none exists yet, instead of overwriting one of ours in place.
	 *
	 * Set for both hooks. The push hook kept being overwritten on the reasoning that it installs
	 * from the scaffold copy of the SAME file, so an overwrite is how a guard fix reaches a project.
	 * In practice it re-delivered whatever aidd's scaffold held that day and staged it in every
	 * project aidd ran on: three unasked-for hook edits in beazley.org's and summon's index on
	 * 2026-10-17/18 (#14410, #14567). The commit hook has a second reason: it installs from
	 * `pre-commit-leak-guard-only`, a deliberately LESSER variant of the file it lands on, so an
	 * overwrite is a downgrade.
	 *
	 * `markers` cannot tell the two variants apart: both carry the line that runs the leak guard,
	 * because both run the same guard first. So from 2026-08-09 every aidd run
	 * replaced the full `pre-commit` with the guard-only one in each `.aidd`-carrying project it
	 * touched and staged the result — dropping `smoke:qc:fast` and `check:licenses` from every
	 * subsequent commit while the hook still read as installed. `aidd` and `podex` were both caught
	 * that way on 2026-08-09; `podex` by `check:shared-core`, `aidd` only indirectly, since a group's
	 * owner is excluded from its own target discovery.
	 *
	 * An existing hook is therefore one of three things, and none of them wants this file: a
	 * stranger's (already refused above), this exact file (nothing to do), or the fuller variant the
	 * fleet sync installed because the repository satisfies its script-name contract. Upgrades in
	 * that direction belong to `sync-shared-core.ts`, which reads the target's `package.json` and can
	 * tell which variant the repository has earned. This installer cannot: it always installs the
	 * guard-only file.
	 */
	keepExisting?: true;
	/** Texts, any one of which marks the hook as ours, so a foreign one is refused, not replaced. */
	markers: readonly string[];
	/** Name in the source hooks folder, which differs from `hook` for the commit guard. */
	sourceFile: string;
}

/**
 * A hook already in the hooks folder: its text, null when there is none, or undefined when it is
 * there and can't be read. The entry itself is inspected first, no link followed, and only a
 * confirmed ENOENT there counts as none. Once an entry exists, any failure to read it, including
 * the ENOENT a link whose target is gone reports, means it can't be read. Such a hook may be
 * someone else's, and must be neither overwritten nor read as ours. A link that resolves is read
 * through, as before.
 */
export async function readExistingHook(path: string): Promise<null | string | undefined> {
	const entry = entryAt(path);
	if (entry === 'absent') return null;
	if (entry === 'unknown') return undefined;
	try {
		return await readFile(path, 'utf8');
	} catch {
		return undefined;
	}
}

export const git = async (
	cwd: string,
	args: string[],
): Promise<{ ok: boolean; stdout: string }> => {
	try {
		const p = Bun.spawn([gitExecutable(), '-C', cwd, ...args], {
			env: buildProjectCommandEnv(),
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
		return { ok: code === 0, stdout: stdout.trim() };
	} catch {
		return { ok: false, stdout: '' };
	}
};

/**
 * Copy one wrapper and the guards it sources into the project's hooks folder, then stage all of
 * them. `hooksRel` is that folder relative to the project root, the spelling git stages it under.
 *
 * Shared by both hooks because the sequence is not obvious and getting half of it right is what
 * ships a broken repository: the wrapper and its guards are one unit, the index mode is the only
 * part that survives a clone, and a wrapper staged without its guards fails on a fresh checkout.
 */
export async function installHook(
	projectDir: string,
	source: string,
	hooksRel: string,
	spec: HookSpec,
): Promise<'foreign-hook' | 'installed' | 'kept' | 'no-source' | 'skipped'> {
	const hooksDir = join(projectDir, hooksRel);
	const hookSource = join(source, spec.sourceFile);
	if (!(await Bun.file(hookSource).exists())) return 'no-source';
	// A hooks folder reached through a link or junction would take every write, the hook's
	// included, wherever it leads: nothing is read or written there.
	if (!hooksFolderInside(projectDir, hooksRel)) return 'skipped';

	// core.hooksPath allows exactly one hook of each name. Overwriting one we did not write would
	// silently disable whatever it was doing, so refuse and leave it to a human to chain.
	const hookPath = join(hooksDir, spec.hook);
	const existing = await readExistingHook(hookPath);
	// A hook that is there but can't be read is left as it is: the install is incomplete.
	if (existing === undefined) return 'skipped';
	const ours = (text: string) => spec.markers.some((marker) => text.includes(marker));
	if (existing !== null && !ours(existing)) return 'foreign-hook';
	const keep = existing !== null && spec.keepExisting === true;

	// Guards are still delivered when the hook is kept, but only the ones that are ABSENT: a
	// repository missing a body its hook sources fails every commit, so healing that is worth doing,
	// while rewriting a guard already on disk is how a stale scaffold copy reverted a fixed
	// screenshot-guard.sh on 2026-08-03. Updating guard bodies belongs to the fleet sync. Every
	// guard is decided before the first write, so a refused one leaves the install untouched.
	const plan = await planGuards(source, hooksDir, spec.guards, keep);
	if (plan === undefined) return 'skipped';
	const delivered: string[] = [];
	try {
		await mkdir(hooksDir, { recursive: true });
		for (const { guard, write } of plan) {
			await writeEntry(join(source, guard), join(hooksDir, guard), write);
			delivered.push(guard);
		}
		if (!keep) {
			await writeEntry(hookSource, hookPath, existing === null ? 'create' : 'replace');
			// The source may be recorded 100644 and the copy keeps that mode, so on POSIX the hook on
			// disk would not run, and would differ from the +x index entry staged below.
			await chmod(hookPath, 0o755);
		}
	} catch {
		return 'skipped';
	}

	// The index mode is the only part that survives a clone: under core.fileMode=false (Windows) git
	// ignores the filesystem exec bit and records 100644, and POSIX git will not run a hook that is
	// not executable — yielding a repository that looks guarded and is not.
	//
	// Skipped for a kept hook, and that is the point of keeping it: `update-index --add` on a file
	// this run did not write would sweep somebody else's unstaged edit into their next commit. A hook
	// already ours was staged by whichever installer put it there, and a mode recorded 100644 is what
	// `check:fleet-hook-wiring` exists to catch.
	const stagedHook = keep
		? { ok: true }
		: await git(projectDir, [
				'update-index',
				'--add',
				'--chmod=+x',
				`${hooksRel}/${spec.hook}`,
			]);
	// Stage every guard body too. Staging only the wrapper lets a routine `git commit` publish a hook
	// that sources a file which is not in the repository — so a fresh clone runs a hook that
	// immediately fails on a missing script. The wrapper and the guards it sources are one unit.
	let stagedGuards = true;
	for (const guard of delivered) {
		const staged = await git(projectDir, ['add', `${hooksRel}/${guard}`]);
		stagedGuards &&= staged.ok;
	}

	if (!stagedHook.ok || !stagedGuards) return 'skipped';
	return keep ? 'kept' : 'installed';
}
