// What a run's checkout holds now, read the way git would commit it: the staged tree and the tree on
// disk, both without `.aidd`, through temporary indexes so the real one is only read. A teardown keeps
// its work from one snapshot (worktree-keep.ts) and compares a second before it removes anything.

import { hiddenRunFiles } from 'aidd-shared/git/shared-copy-list';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitTimed, type GitTimedOptions, TEARDOWN_STEP_TIMEOUT_MS } from './git-timed.ts';

const METADATA_DIR = '.aidd';

/** The trees a keep compares: the checkout as it is now, both without `.aidd`. */
export interface Snapshot {
	head: string;
	indexTree: string;
	workingTree: string;
}

export class KeepRefusal extends Error {}

export async function must(
	cwd: string,
	args: string[],
	what: string,
	options?: GitTimedOptions,
): Promise<string> {
	const result = await gitTimed(cwd, args, options);
	if (result.code !== 0) {
		const said =
			result.code === null ? 'it overran its deadline' : result.stderr || 'no message';
		throw new KeepRefusal(`${what} failed (${said})`);
	}
	return result.stdout;
}

/** A copy of the worktree's real index, for exactly what is staged; the real one is only read. */
async function indexCopy(dir: string, tmp: string): Promise<string> {
	const real = await must(
		dir,
		['rev-parse', '--path-format=absolute', '--git-path', 'index'],
		'finding the index',
	);
	const copy = join(tmp, 'staged');
	await copyFile(real, copy).catch((err: unknown) => {
		throw new KeepRefusal(`copying the index failed (${String(err)})`);
	});
	return copy;
}

/** The tree of an index copy once `.aidd` is put back to HEAD's, so no metadata change reaches
 * the snapshot. Done after any `add`, since naming a gitignored `.aidd` in one makes git refuse. */
async function treeWithoutMetadata(dir: string, index: string, what: string): Promise<string> {
	const env = { GIT_INDEX_FILE: index };
	await must(dir, ['reset', '-q', 'HEAD', '--', METADATA_DIR], 'excluding .aidd', { env });
	return must(dir, ['write-tree'], `writing the ${what} tree`, { env });
}

/** Index states a snapshot can't capture faithfully: unmerged entries, and skip-worktree entries
 * (a sparse checkout), whose files are absent from disk without being deleted. */
async function refuseUnsupported(dir: string): Promise<void> {
	if ((await must(dir, ['ls-files', '-u'], 'reading the index')) !== '')
		throw new KeepRefusal('the index has unmerged entries');
	const tagged = await must(dir, ['ls-files', '-t'], 'reading the index flags');
	if (tagged.split('\n').some((line) => line.startsWith('S ')))
		throw new KeepRefusal('the index has skip-worktree entries');
}

/** A tree holding a nested git checkout records it only as a gitlink (mode 160000), a commit id
 * with none of the nested checkout's own uncommitted files or history, so the ref couldn't bring
 * it back. Such a checkout is kept whole instead. Checked on both trees, since `add -A` turns an
 * untracked nested checkout into a gitlink of its own. */
async function refuseGitlinks(dir: string, tree: string): Promise<void> {
	const entries = await must(dir, ['ls-tree', '-r', tree], 'listing the snapshot');
	if (entries.split('\n').some((line) => line.startsWith('160000 ')))
		throw new KeepRefusal('it holds a nested git checkout, which a kept ref cannot restore');
}

/** Adds the run's own files that a shared copy's line in info/exclude hides, which `add -A` skips. */
async function addHiddenFiles(dir: string, env: Record<string, string>): Promise<void> {
	const hidden = await hiddenRunFiles(dir, TEARDOWN_STEP_TIMEOUT_MS).catch((err: unknown) => {
		const said = err instanceof Error ? err.message : String(err);
		throw new KeepRefusal(`looking for files a shared copy's line hides failed (${said})`);
	});
	if (hidden.length === 0) return;
	const add = ['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-'];
	await must(dir, [...add, '--pathspec-file-nul'], 'reading the hidden files', {
		env,
		stdin: hidden.join('\0'),
	});
}

/** The on-disk state, read into a fresh index of the staged tree rather than a copy of the real
 * index, so no index flag (assume-unchanged, fsmonitor-valid) can hide an edit: every file is
 * hashed again. Starting from the staged tree keeps a force-added ignored file tracked. */
async function workingTreeOf(dir: string, tmp: string, indexTree: string): Promise<string> {
	const index = join(tmp, 'working');
	const env = { GIT_INDEX_FILE: index };
	await must(dir, ['read-tree', indexTree], 'reading the staged tree into a fresh index', {
		env,
	});
	const add = ['-c', 'core.fsmonitor=false', 'add', '-A', '--', '.'];
	await must(dir, add, 'reading the working tree', { env });
	await addHiddenFiles(dir, env);
	return treeWithoutMetadata(dir, index, 'working');
}

/** The index tree and working tree of the checkout as it is now. Throws KeepRefusal on an index
 * it can't capture, or any failed step. */
export async function snapshot(dir: string): Promise<Snapshot> {
	await refuseUnsupported(dir);
	const tmp = await mkdtemp(join(tmpdir(), 'aidd-keep-'));
	try {
		const head = await must(dir, ['rev-parse', '--verify', 'HEAD^{commit}'], 'reading HEAD');
		const staged = await indexCopy(dir, tmp);
		const indexTree = await treeWithoutMetadata(dir, staged, 'index');
		await refuseGitlinks(dir, indexTree);
		const workingTree = await workingTreeOf(dir, tmp, indexTree);
		await refuseGitlinks(dir, workingTree);
		return { head, indexTree, workingTree };
	} finally {
		await rm(tmp, { force: true, recursive: true }).catch(() => {});
	}
}

/** A fresh snapshot, or why one couldn't be taken. */
export async function snapshotCheckout(dir: string): Promise<{ refused: string } | Snapshot> {
	try {
		return await snapshot(dir);
	} catch (err) {
		if (err instanceof KeepRefusal) return { refused: err.message };
		throw err;
	}
}
