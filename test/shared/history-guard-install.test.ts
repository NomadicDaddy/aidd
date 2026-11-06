import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { ensureHistoryGuard, HOOKS_DIR } from '../../shared/src/metadata/history-guard.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// The guard is installed where .aidd/ is created, not where git is initialized — because only one
// of the four ingestion lanes inits git. These cases pin that seam's behaviour, especially the
// `Ingest Existing` shape: a repository that already exists and already has a remote.
const AIDD_ROOT = resolve(import.meta.dir, '..', '..');
const tmpRoot = testTempDirSync('guard-install');
let seq = 0;

const git = (cwd: string, args: string[]): string => {
	const p = Bun.spawnSync(['git', '-C', cwd, ...args], { windowsHide: true });
	return new TextDecoder().decode(p.stdout).trim();
};

const makeRepo = async (name: string, opts: { remote?: boolean } = {}): Promise<string> => {
	const dir = join(tmpRoot, `${name}-${seq++}`);
	await mkdir(dir, { recursive: true });
	git(dir, ['init', '-q', '-b', 'main', '.']);
	if (opts.remote === true)
		git(dir, ['remote', 'add', 'origin', 'https://example.invalid/x.git']);
	return dir;
};

const indexMode = (dir: string): string =>
	git(dir, ['ls-files', '-s', `${HOOKS_DIR}/pre-push`]).split(/\s+/)[0] ?? '';

describe('ensureHistoryGuard', () => {
	test('Ingest Existing: guards a pre-existing repo that already has a remote', async () => {
		// The lane that inits no git and needs the guard most.
		const dir = await makeRepo('ingest', { remote: true });
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(existsSync(join(dir, HOOKS_DIR, 'pre-push'))).toBe(true);
		expect(existsSync(join(dir, HOOKS_DIR, 'aidd-history-guard.sh'))).toBe(true);
		expect(git(dir, ['config', 'core.hooksPath'])).toBe(HOOKS_DIR);
		expect(indexMode(dir)).toBe('100755');
		// The old layout is never written (Phillip #37401).
		expect(existsSync(join(dir, '.githooks'))).toBe(false);
	});

	test('guards a remote-less repo too — dormant, but armed the moment a remote appears', async () => {
		const dir = await makeRepo('managed');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(indexMode(dir)).toBe('100755');
	});

	test('is idempotent — both seams may call it for the same project', async () => {
		const dir = await makeRepo('twice');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(indexMode(dir)).toBe('100755');
	});

	test('a repository still on .githooks is left for the fleet sweep, untouched', async () => {
		// Topping an old-layout repository up with more .githooks files is how that layout kept
		// spreading. Moving it means retiring its copies too, which is the sweep's job.
		const dir = await makeRepo('legacy');
		await mkdir(join(dir, '.githooks'), { recursive: true });
		await writeFile(join(dir, '.githooks', 'pre-push'), '#!/bin/sh\n# aidd history guard\n');
		git(dir, ['config', 'core.hooksPath', '.githooks']);
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('legacy-layout');
		expect(git(dir, ['config', 'core.hooksPath'])).toBe('.githooks');
		expect(existsSync(join(dir, HOOKS_DIR))).toBe(false);
		expect(existsSync(join(dir, '.githooks', 'pre-commit'))).toBe(false);
		expect(git(dir, ['diff', '--cached', '--name-only'])).toBe('');
	});

	test('a fresh clone of an old-layout repository, with no hooksPath yet, is left alone too', async () => {
		// A clone has no core.hooksPath until its `prepare` runs, so hooksPath alone cannot say which
		// layout a repository is on. Installing here staged the managed hooks beside the tracked
		// .githooks/ — the mixed layout the sweep removes (Morticia M-1 on 6c353a55).
		for (const hook of ['pre-push', 'pre-commit']) {
			const dir = await makeRepo(`fresh-clone-${hook}`);
			await mkdir(join(dir, '.githooks'), { recursive: true });
			await writeFile(join(dir, '.githooks', hook), '#!/bin/sh\n# aidd history guard\n');
			git(dir, ['add', `.githooks/${hook}`]);
			expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('legacy-layout');
			expect(git(dir, ['config', 'core.hooksPath'])).toBe('');
			expect(existsSync(join(dir, HOOKS_DIR))).toBe(false);
			expect(git(dir, ['diff', '--cached', '--name-only'])).toBe(`.githooks/${hook}`);
		}
	});

	test('a non-repo directory is left alone', async () => {
		const dir = join(tmpRoot, `plain-${seq++}`);
		await mkdir(dir, { recursive: true });
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('not-a-repo');
		expect(existsSync(join(dir, 'scripts'))).toBe(false);
	});

	test('a repo reached through an aliased path is still the project’s own', async () => {
		// git answers `--show-toplevel` with the RESOLVED real path, so any aliased spelling of
		// the project directory — a Windows `subst` drive, a symlink, a junction — compares
		// unequal to it, and the project's own repository was refused as someone else's.
		// `junction` is Windows-only and ignored elsewhere: no elevation needed there, plain
		// symlink here.
		const dir = await makeRepo('aliased');
		const alias = join(tmpRoot, `aliased-link-${seq++}`);
		await symlink(dir, alias, 'junction');

		expect(await ensureHistoryGuard(alias, AIDD_ROOT)).toBe('installed');
		expect(indexMode(dir)).toBe('100755');
	});

	test('a project nested inside someone else’s repo is NOT guarded', async () => {
		// Rewriting a parent repository's hooks from a subdirectory would be an act of vandalism.
		const parent = await makeRepo('parent');
		const nested = join(parent, 'sub');
		await mkdir(nested, { recursive: true });
		expect(await ensureHistoryGuard(nested, AIDD_ROOT)).toBe('not-a-repo');
		expect(existsSync(join(parent, 'scripts'))).toBe(false);
	});

	test('stages the wrapper AND every guard it sources — a lone wrapper references scripts not in the repo', async () => {
		const dir = await makeRepo('both-staged');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		const staged = git(dir, ['diff', '--cached', '--name-only']).split('\n');
		expect(staged).toContain(`${HOOKS_DIR}/pre-push`);

		// Derive the invariant from the wrapper itself: whatever guard scripts pre-push invokes
		// (`bash "$hooks_dir/<name>"`) MUST have been copied in and staged. This fails the moment a
		// guard is added to the pre-push without teaching ensureHistoryGuard to ship it — the exact
		// break that let a pre-push reference a missing screenshot-guard.sh.
		const wrapper = readFileSync(join(dir, HOOKS_DIR, 'pre-push'), 'utf8');
		const sourced = [...wrapper.matchAll(/\$hooks_dir\/([\w.-]+)/g)]
			.map((m) => m[1])
			.filter((n): n is string => n !== undefined);
		expect(sourced).toContain('aidd-history-guard.sh');
		expect(sourced).toContain('screenshot-guard.sh');
		for (const guard of sourced) {
			expect(existsSync(join(dir, HOOKS_DIR, guard))).toBe(true);
			expect(staged).toContain(`${HOOKS_DIR}/${guard}`);
		}
	});

	test('refuses to hijack Husky — an existing core.hooksPath is never redirected', async () => {
		// core.hooksPath holds ONE value. Pointing it at the managed folder silently disables
		// whatever it named before, and `Ingest Existing` aims this at arbitrary repositories.
		const dir = await makeRepo('husky');
		await mkdir(join(dir, '.husky'), { recursive: true });
		await writeFile(join(dir, '.husky', 'pre-commit'), '#!/bin/sh\necho lint\n');
		git(dir, ['config', 'core.hooksPath', '.husky']);

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('foreign-hooks-path');
		expect(git(dir, ['config', 'core.hooksPath'])).toBe('.husky');
		expect(existsSync(join(dir, 'scripts'))).toBe(false);
	});

	test('refuses to orphan real hooks living in .git/hooks', async () => {
		// With core.hooksPath unset git runs .git/hooks; redirecting would strand them.
		const dir = await makeRepo('existing-hooks');
		const hooks = join(dir, '.git', 'hooks');
		await mkdir(hooks, { recursive: true });
		await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\necho existing\n');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('foreign-hooks-path');
		expect(git(dir, ['config', 'core.hooksPath'])).toBe('');
	});

	test('git ships inert *.sample hooks — those must not block installation', async () => {
		const dir = await makeRepo('samples-only');
		const hooks = join(dir, '.git', 'hooks');
		await mkdir(hooks, { recursive: true });
		await writeFile(join(hooks, 'pre-commit.sample'), '#!/bin/sh\nexit 0\n');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
	});

	test('refuses to clobber a foreign pre-push hook', async () => {
		// core.hooksPath allows exactly one; silently replacing it would disable whatever it did.
		const dir = await makeRepo('foreign');
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		await writeFile(join(dir, HOOKS_DIR, 'pre-push'), '#!/usr/bin/env bash\necho mine\n');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('foreign-hook');
		expect(await Bun.file(join(dir, HOOKS_DIR, 'pre-push')).text()).toContain('echo mine');
	});

	test('a missing guard source degrades instead of throwing', async () => {
		const dir = await makeRepo('no-source');
		expect(await ensureHistoryGuard(dir, join(tmpRoot, 'nowhere'))).toBe('no-source');
	});

	test('installs the commit-time leak guard alongside the push guard', async () => {
		// A project is unguarded at commit time from creation until the next fleet-wide sync
		// otherwise, which is exactly the window in which it accumulates its first secrets.
		const dir = await makeRepo('commit-guard');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');

		const hook = join(dir, HOOKS_DIR, 'pre-commit');
		expect(existsSync(hook)).toBe(true);
		// The leak guard and the decoder it reads binary-reported files with, beside it.
		for (const guard of ['leak-guard.sh', 'leak-guard-decode.sh']) {
			expect(existsSync(join(dir, HOOKS_DIR, guard))).toBe(true);
		}

		// The guard-only variant, not aidd's own pre-commit: a scaffolded package.json does not define
		// check:licenses, and a hook that calls a task the project does not define fails every commit
		// rather than guarding one.
		// Matched against executable lines only: the file's header explains the script-name contract
		// at length, so a substring search over the whole body finds those names in prose.
		const body = readFileSync(hook, 'utf8');
		expect(body).toContain('bash "$hooks_dir/leak-guard.sh"');
		expect(body).not.toMatch(/^\s*bun run /m);

		const staged = git(dir, ['diff', '--cached', '--name-only']).split('\n');
		expect(staged).toContain(`${HOOKS_DIR}/pre-commit`);
		expect(staged).toContain(`${HOOKS_DIR}/leak-guard.sh`);
		expect(staged).toContain(`${HOOKS_DIR}/leak-guard-decode.sh`);
		expect(git(dir, ['ls-files', '-s', `${HOOKS_DIR}/pre-commit`]).split(/\s+/)[0]).toBe(
			'100755',
		);
		// The file on disk is what git runs. Windows has no exec bit to check; on POSIX a hook copied
		// from a 100644 source is skipped by git unless it is made executable there too.
		if (process.platform !== 'win32') {
			for (const name of ['pre-commit', 'pre-push']) {
				expect(statSync(join(dir, HOOKS_DIR, name)).mode & 0o111).toBe(0o111);
			}
		}
	});

	test('keeps an existing pre-commit that already carries the marker — it may be the richer variant', async () => {
		// The 2026-08-09 downgrade. What this installs is deliberately the LESSER of two pre-commit
		// variants, and the marker it is guarded by (the line that runs leak-guard.sh) is a line both
		// variants carry — so the foreign-hook test passes on the full hook and the copy proceeds.
		// Every aidd run then replaced the richer hook with the poorer one and staged the result, in
		// this repository among 31 others. A hook that already exists is never overwritten.
		const dir = await makeRepo('richer-commit');
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		const mine =
			'#!/usr/bin/env bash\nbash "$hooks_dir/leak-guard.sh"\nbun run check:licenses\n';
		await writeFile(join(dir, HOOKS_DIR, 'pre-commit'), mine);

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(readFileSync(join(dir, HOOKS_DIR, 'pre-commit'), 'utf8')).toBe(mine);

		const staged = git(dir, ['diff', '--cached', '--name-only']).split('\n');
		expect(staged).not.toContain(`${HOOKS_DIR}/pre-commit`);
		// The guard the kept hook chains is still delivered: keeping the hook must not leave it
		// sourcing a script that is not there, which under `set -euo pipefail` fails every commit.
		expect(existsSync(join(dir, HOOKS_DIR, 'leak-guard.sh'))).toBe(true);
		expect(staged).toContain(`${HOOKS_DIR}/leak-guard.sh`);
	});

	test('still recognises a pre-commit that runs the guard by its old .githooks path', async () => {
		// Hooks installed before smokestack 0.6 ran `bash .githooks/leak-guard.sh` by path, so that
		// line marks the hook as ours too, and it is kept for the fleet sync rather than refused
		// as foreign (Phillip #27892).
		const dir = await makeRepo('older-commit');
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		const mine = '#!/usr/bin/env bash\nbash .githooks/leak-guard.sh\nbun run check:licenses\n';
		await writeFile(join(dir, HOOKS_DIR, 'pre-commit'), mine);

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(readFileSync(join(dir, HOOKS_DIR, 'pre-commit'), 'utf8')).toBe(mine);
	});

	test('leaves an existing push hook and its guard bodies alone, and stages none of them', async () => {
		// 2026-10-17/18: the push spec rewrote every guard body from aidd's scaffold and staged it, so
		// each aidd run on beazley.org and summon left three hook edits in their index (#14410, #14567).
		// A body already on disk is the fleet sync's to update; only a missing one is healed here.
		const dir = await makeRepo('kept-push');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');

		// The project's own older hook and guard, in its index as a commit would leave them.
		const hooksDir = join(dir, HOOKS_DIR);
		const wrapper = '#!/usr/bin/env bash\n# aidd history guard, older wrapper\n';
		const body = '#!/usr/bin/env bash\n# an older force-push guard\n';
		await writeFile(join(hooksDir, 'pre-push'), wrapper);
		await writeFile(join(hooksDir, 'force-push-guard.sh'), body);
		git(dir, ['add', `${HOOKS_DIR}/pre-push`, `${HOOKS_DIR}/force-push-guard.sh`]);
		await rm(join(hooksDir, 'screenshot-guard.sh'));

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('installed');
		expect(readFileSync(join(hooksDir, 'pre-push'), 'utf8')).toBe(wrapper);
		expect(readFileSync(join(hooksDir, 'force-push-guard.sh'), 'utf8')).toBe(body);
		expect(git(dir, ['show', `:${HOOKS_DIR}/pre-push`])).toBe(wrapper.trim());
		expect(git(dir, ['show', `:${HOOKS_DIR}/force-push-guard.sh`])).toBe(body.trim());
		// The one missing body is healed, and disk and index agree again.
		expect(existsSync(join(hooksDir, 'screenshot-guard.sh'))).toBe(true);
		expect(git(dir, ['diff', '--name-only'])).toBe('');
	});

	test('refuses to clobber a foreign pre-commit, and says which hook it refused', async () => {
		// The push guard still installs: it is the stronger obligation of the two, and a project
		// that can only have one should get the one that keeps `.aidd/` history off a remote.
		const dir = await makeRepo('foreign-commit');
		await mkdir(join(dir, HOOKS_DIR), { recursive: true });
		await writeFile(join(dir, HOOKS_DIR, 'pre-commit'), '#!/usr/bin/env bash\necho mine\n');

		expect(await ensureHistoryGuard(dir, AIDD_ROOT)).toBe('foreign-commit-hook');
		expect(await Bun.file(join(dir, HOOKS_DIR, 'pre-commit')).text()).toContain('echo mine');
		expect(indexMode(dir)).toBe('100755');
	});

	test('installs nothing when the run’s write allowlist excludes the hooks folder', async () => {
		// The metadata-only project-intake failure: this installer copies seven files into the hooks
		// folder and stages them, entirely outside the allowlist gate every other scaffold copy
		// passes through. The write guard then charged aidd's own infrastructure writes to the agent
		// and failed the run.
		const dir = await makeRepo('allowlisted-out');
		expect(await ensureHistoryGuard(dir, AIDD_ROOT, { writeAllowlist: ['.aidd'] })).toBe(
			'write-allowlist',
		);
		expect(existsSync(join(dir, 'scripts'))).toBe(false);
		expect(git(dir, ['diff', '--cached', '--name-only'])).toBe('');
		expect(git(dir, ['config', 'core.hooksPath'])).toBe('');
	});

	test('an allowlist that names the hooks folder still installs', async () => {
		const dir = await makeRepo('allowlisted-in');
		expect(
			await ensureHistoryGuard(dir, AIDD_ROOT, { writeAllowlist: ['.aidd', HOOKS_DIR] }),
		).toBe('installed');
		expect(indexMode(dir)).toBe('100755');
	});
});
