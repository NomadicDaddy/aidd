import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { isPathAllowlisted } from '../pipeline/writeAllowlist.ts';
import { resolveRootDir } from '../runtime/rootDir.ts';
import { installCommitCompanions } from './history-guard/commit-companions.ts';
import { git, installHook } from './history-guard/install-hook.ts';

/**
 * Installs the pre-push `.aidd` history guard into a project, if that project is a git repository.
 *
 * Called wherever aidd creates `.aidd/` — which is the ONE thing every ingestion lane has in common.
 * Hooking a git-init function instead covers only the lane that calls it: `Create Fresh` sets
 * `initGitAfterScaffold`, but `From Template` lets the template init its own git, `From GitHub`
 * runs degit's init, and `Ingest Existing` never inits anything because the repository already
 * exists. That last one is the dangerous case — it writes `.aidd/` into a repo that already has
 * whatever remote it was cloned from, which is precisely how a repository ends up with a published
 * `.aidd/` history nobody intended.
 *
 * Guarding on "has a `.aidd/`" rather than "was created a particular way" is what makes new lanes
 * safe by default: a future ingestion path gets the guard without its author knowing this exists.
 *
 * Best-effort throughout. A project without git, a read-only checkout, or a git too old for
 * `--chmod` must never fail the caller: an unguarded project is a smaller problem than an aidd run
 * that refuses to start.
 */

const HOOK = 'pre-push';
/**
 * Where the hooks live in a project, and where they are installed from in aidd: smokestack's managed
 * layout (Phillip #12663, #37416). aidd carries smokestack's pinned copies in this same folder, so a
 * project gets exactly the bytes smokestack delivers, and smokestack's fleet sync later finds them
 * current rather than foreign. The old `.githooks/` layout is never written.
 */
export const HOOKS_DIR = 'scripts/smokestack/hooks';
/** The hooks folder a repository moved off. One still pointed there is left for the fleet sweep. */
const LEGACY_HOOKS_DIR = '.githooks';
/**
 * Every guard body the wrapper sources. The wrapper and the scripts it invokes are one unit: adding
 * a `bash "$hooks_dir/<guard>.sh"` line to the pre-push WITHOUT listing the guard here ships a hook
 * that immediately fails on a missing script in every derived project. A guard absent from the
 * source is simply skipped (see the existence check below).
 *
 * Exported because this installer is not the list's only reader: scripts/check-hook-parity.ts and
 * the push-guards contract test hold it equal to what the hook invokes and to what the source
 * folder carries. They must agree on the file set, and a second literal is how they would stop agreeing —
 * the fleet installer that used to sit in scripts/ kept its own list and shipped a hook calling a
 * guard it did not deliver for that exact reason. scripts/ imports this; shared/ never imports
 * scripts/.
 */
export const GUARDS = ['force-push-guard.sh', 'aidd-history-guard.sh', 'screenshot-guard.sh'];
const MARKER = 'aidd history guard';

export const COMMIT_HOOK = 'pre-commit';
/**
 * The scaffolded commit hook is the leak-guard-only variant, deliberately not aidd's own
 * `pre-commit`. That one runs `bun run check:licenses` and `bun run smoke:qc:fast`, and a scaffolded
 * package.json defines only the second: a project born with it would fail every commit rather than
 * be guarded by one. `pre-commit-leak-guard-only` names no task at all, so it runs anywhere, and
 * scripts/smokestack/sync-shared-core.ts reaches the same conclusion from that group's
 * `requiresScripts` / `fallbackSource` — it upgrades the hook in place once a project defines both names.
 *
 * Without this, a project is unguarded at commit time from creation until the next fleet-wide
 * sync, which is exactly the window in which a fresh project accumulates its first secrets.
 */
export const COMMIT_SOURCE = 'pre-commit-leak-guard-only';
/**
 * Every guard the guard-only hook sources, directly or through the leak guard, which loads
 * `leak-guard-scan.sh` and `leak-guard-private.sh` from beside itself and reads binary-reported
 * files with `leak-guard-decode.sh`. Each one it lacks stops every commit, so `check:hook-parity`
 * follows those references in the pinned copies and holds this list to them. The private tier only
 * warns when no pattern file is configured, as in a scaffolded project. Deliberately shorter than
 * the `leak-guard-hooks` file list in scripts/smokestack/shared-core-manifest.json: the fleet sync
 * also carries `leak-guard-setup.sh`, which seeds the tier-2 pattern file from a `prepare` script,
 * and a scaffolded package.json has no `prepare` to run it. Copying it here would deliver a file
 * nothing invokes.
 */
export const COMMIT_GUARDS = [
	'leak-guard.sh',
	'leak-guard-decode.sh',
	'leak-guard-private.sh',
	'leak-guard-scan.sh',
];
/**
 * What marks a commit hook as ours. Smokestack 0.6.x hooks find their guard beside themselves
 * (`"$hooks_dir/leak-guard.sh"`); hooks installed before that ran `.githooks/leak-guard.sh` by path.
 * Both are ours, so a project guarded under the older hook is kept for the fleet sync to upgrade
 * rather than refused as foreign (Phillip #27892).
 */
const COMMIT_MARKERS = ['bash "$hooks_dir/leak-guard.sh"', 'bash .githooks/leak-guard.sh'];

export type GuardOutcome =
	| 'aidd-ignored'
	| 'foreign-commit-hook'
	| 'foreign-hook'
	| 'foreign-hooks-path'
	| 'installed'
	| 'legacy-layout'
	| 'no-source'
	| 'not-a-repo'
	| 'removed-by-project'
	| 'skipped'
	| 'smokestack-managed'
	| 'write-allowlist';

/** True when the repository tracks a push or commit hook in the old .githooks/ folder. */
async function tracksLegacyHook(projectDir: string): Promise<boolean> {
	const paths = [`${LEGACY_HOOKS_DIR}/${HOOK}`, `${LEGACY_HOOKS_DIR}/${COMMIT_HOOK}`];
	const tracked = await git(projectDir, ['ls-files', '--', ...paths]);
	return tracked.ok && tracked.stdout !== '';
}

/** No commit on any branch: HEAD alone can't say, because an orphan branch has none either. */
async function hasNoCommits(projectDir: string): Promise<boolean> {
	const commits = await git(projectDir, ['rev-list', '-n', '1', '--all']);
	return commits.ok && commits.stdout === '';
}

/**
 * Why a repository that does not track the push hook should be left without one, if it should.
 * A repository that ignores `.aidd/` cannot commit `.aidd` history, so there is nothing to guard;
 * one whose own history deleted the hook decided against it, and a stale local core.hooksPath
 * still naming `.githooks` is not consent to put it back. A Director run on github-profile
 * (2026-10-23) re-installed and staged six hook files that Phillip's own commit 8bf69bf had removed
 * from that public repository. A repository with no commits has decided nothing, and the scaffold
 * gives every fresh project a `/.aidd/` ignore rule, so it takes the hooks and their leak guard.
 */
async function guardDeclined(projectDir: string): Promise<GuardOutcome | undefined> {
	// The push hook already tracked in the managed folder is the project's own decision to be guarded.
	const tracked = await git(projectDir, ['ls-files', '--', `${HOOKS_DIR}/${HOOK}`]);
	if (tracked.ok && tracked.stdout !== '') return undefined;
	if (await hasNoCommits(projectDir)) return undefined;
	// A path inside .aidd/features, so a rule ignoring only some .aidd subfolders doesn't count.
	const ignored = await git(projectDir, ['check-ignore', '-q', '.aidd/features/feature.json']);
	if (ignored.ok) return 'aidd-ignored';
	// A deletion in either home counts: a project that removed its push hook decided against it,
	// whichever layout it was on at the time.
	const removal = ['log', '-1', '--format=%H', '--diff-filter=D', '--'];
	const paths = [`${LEGACY_HOOKS_DIR}/${HOOK}`, `${HOOKS_DIR}/${HOOK}`];
	const removed = await git(projectDir, [...removal, ...paths]);
	return removed.ok && removed.stdout !== '' ? 'removed-by-project' : undefined;
}

export interface EnsureHistoryGuardOptions {
	/**
	 * Relative paths the current run is permitted to write, as passed to `--write-allowlist`.
	 * When set and the hooks folder is not among them, nothing is installed and the outcome is
	 * `'write-allowlist'`.
	 *
	 * This is the same gate `scaffoldProjectAssets` applies to every other file aidd puts in a
	 * project, and it exists for the same reason: a run under an allowlist is measured against
	 * that allowlist afterwards, so anything aidd writes outside it is charged to the agent. A
	 * metadata-only pipeline session (allowlist `.aidd`) installing five `.githooks/` files and
	 * staging them is how `project-intake` failed step 1 with "Metadata-only session wrote
	 * outside .aidd/: .githooks/…" — a violation the agent had no part in and no way to avoid.
	 */
	writeAllowlist?: string[];
}

/**
 * @param rootDir aidd's install root. Resolved from this module's own location by default, so
 *   callers that do not already track it (the web import path threads `config`, not `rootDir`)
 *   need not plumb a parameter through every layer to reach it. Overridable for tests.
 */
export async function ensureHistoryGuard(
	projectDir: string,
	rootDir: string = resolveRootDir(import.meta.url, 3),
	options: EnsureHistoryGuardOptions = {},
): Promise<GuardOutcome> {
	// Refuse before touching anything: this installer copies seven files into the hooks folder AND
	// stages them, so a half-run under an allowlist is worse than no run at all.
	if (
		options.writeAllowlist !== undefined &&
		!isPathAllowlisted(HOOKS_DIR, options.writeAllowlist)
	) {
		return 'write-allowlist';
	}

	// Only guard a repository the project OWNS. Without this, a project nested inside an unrelated
	// repo (a monorepo subdir, or anything under a checked-out parent) would have its parent's hooks
	// rewritten from underneath it.
	// `--show-prefix` is projectDir's path relative to the repository root, and is empty exactly
	// when projectDir IS that root. Ask for it rather than comparing `--show-toplevel` against
	// projectDir: git answers with the resolved real path, so under an aliased path — a Windows
	// `subst` drive, a symlink, a junction — the two spellings never match and a repository the
	// project owns is refused as someone else's.
	const prefix = await git(projectDir, ['rev-parse', '--show-prefix']);
	if (!prefix.ok || prefix.stdout !== '') return 'not-a-repo';

	const declined = await guardDeclined(projectDir);
	if (declined !== undefined) return declined;

	// aidd's own pinned copy of smokestack's managed hooks is the single source. It was a separate
	// scaffolding/.githooks copy, which drifted: by 2026-11-06 its leak guard sourced a decoder the
	// scaffold never shipped.
	const source = join(rootDir, HOOKS_DIR);
	const hookSource = join(source, HOOK);
	if (!(await Bun.file(hookSource).exists())) return 'no-source';

	// A repository may already run hooks from somewhere else. core.hooksPath is a single value, so
	// pointing it at the managed folder silently disables whatever it named before — Husky (.husky)
	// being the common case, and `Ingest Existing` pointing this at arbitrary third-party
	// repositories being the common opportunity. Never redirect a hooks path we did not set.
	const configured = await git(projectDir, ['config', '--local', 'core.hooksPath']);
	const current = configured.ok ? configured.stdout.replace(/\/$/, '') : '';
	// A repository still on the old layout is guarded by its own copies, and moving it means
	// retiring those copies too, which is the fleet sweep's job. Topping .githooks up here is how
	// the old layout kept spreading (Phillip #37401). The tracked hooks decide it, whatever hooksPath
	// says: a fresh clone has no hooksPath until its `prepare` runs, and a repository mid-move, or
	// one moved but still tracking .githooks for its own tests (ai-cleaner), already points at the
	// managed folder. Installing beside a tracked .githooks/ in any of them stages the mixed layout
	// the sweep removes (Morticia M-1 on 6c353a55, Roger #37465).
	if (current === LEGACY_HOOKS_DIR || (await tracksLegacyHook(projectDir)))
		return 'legacy-layout';
	// A hooks path already set to smokestack's managed folder is smokestack's to keep (Phillip
	// #74778, A on #74770). aidd writes nothing there: no core.hooksPath write and no hook or guard
	// added or replaced, even when one is missing. Those files are smokestack's delivered copies,
	// pinned by checksum, so a missing one is a broken delivery for smokestack's own check to
	// report, never something aidd patches from outside it.
	if (current === HOOKS_DIR) return 'smokestack-managed';
	if (current !== '') return 'foreign-hooks-path';

	// With core.hooksPath unset, git runs .git/hooks. Redirecting to the managed folder would
	// disable any real hook living there. Git ships *.sample files that are inert by design — those
	// do not count.
	if (current === '') {
		const gitDir = await git(projectDir, ['rev-parse', '--git-path', 'hooks']);
		if (gitDir.ok) {
			const legacy = join(projectDir, gitDir.stdout);
			try {
				const entries = await readdir(legacy);
				if (entries.some((e) => !e.endsWith('.sample'))) return 'foreign-hooks-path';
			} catch {
				/* No .git/hooks directory — nothing to preserve. */
			}
		}
	}

	// Kept like the commit hook. Rewriting a guarded project's push hook and guard bodies from this
	// install's copy, and staging them, put three unasked-for hook edits in beazley.org's and
	// summon's index on 2026-10-17/18 (#14410, #14567): every aidd run on a repository re-delivered
	// whatever aidd's scaffold held that day. Updating hooks a project already has belongs to the
	// fleet sync, which smokestack owns.
	const push = await installHook(projectDir, source, HOOKS_DIR, {
		guards: GUARDS,
		hook: HOOK,
		keepExisting: true,
		markers: [MARKER],
		sourceFile: HOOK,
	});
	// Report what actually happened. Returning 'installed' unconditionally would let a read-only
	// checkout, a locked index, or a git too old for --chmod look identical to success — and the
	// entire point of this guard is that a silent no-op is the worst outcome. 'kept' is folded into
	// 'installed' rather than added to GuardOutcome, so callers keep one vocabulary for "this
	// project is guarded".
	if (push !== 'installed' && push !== 'kept') return push;

	const configured2 = await git(projectDir, ['config', 'core.hooksPath', HOOKS_DIR]);
	if (!configured2.ok) return 'skipped';

	// The commit-time guard is installed second and reported separately, because it is the weaker
	// of the two obligations: the push guard is what keeps `.aidd/` history off a remote, so a
	// project that gets one and not the other should get that one. A source without the leak guard
	// simply yields the push-only install ('no-source' below falls through to 'installed').
	const commit = await installHook(projectDir, source, HOOKS_DIR, {
		guards: COMMIT_GUARDS,
		hook: COMMIT_HOOK,
		keepExisting: true,
		markers: COMMIT_MARKERS,
		sourceFile: COMMIT_SOURCE,
	});
	if (commit === 'foreign-hook') return 'foreign-commit-hook';
	if (commit === 'skipped') return 'skipped';
	// commit-msg reads the verdict that pre-commit writes; a foreign one is a commit-time hook too.
	const companions = await installCommitCompanions(projectDir, source, HOOKS_DIR, COMMIT_HOOK);
	return companions === 'foreign-hook' ? 'foreign-commit-hook' : companions;
}
