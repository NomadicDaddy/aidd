// Keeping a run's uncommitted work before its worktree is removed. A run can end with staged,
// modified or untracked source it never committed (a refused commit, a crash, a failed gate), and
// teardown force-removes the checkout. So before anything is removed, the work is saved the way
// git keeps a work-in-progress pair, without `git stash`: commit I holds exactly what was staged,
// commit W holds what was on disk on top of it, and `refs/aidd/kept/<runId>` names W. Metadata
// under `.aidd/` is left out of both, since the run's write-back owns it. W's message carries
// trailers naming the run, its branch and its records, so the ref can be found without any ledger
// line (kept-work.ts). Every step fails closed: a keep that can't be made faithfully keeps the
// checkout.

import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitTimed, type GitTimedOptions } from './git-timed.ts';
import {
	type KeptChange,
	type KeptCommit,
	keptMessage,
	keptRefOf,
	type KeptTrailers,
	type KeptWork,
	parseChanges,
	readKeptCommit,
} from './kept-work.ts';

const METADATA_DIR = '.aidd';

// The kept commits are aidd's own bookkeeping, so they never depend on the checkout having a git
// identity configured: a missing one would otherwise refuse the keep and strand the checkout.
const KEPT_IDENTITY = {
	GIT_AUTHOR_EMAIL: 'aidd@localhost',
	GIT_AUTHOR_NAME: 'aidd',
	GIT_COMMITTER_EMAIL: 'aidd@localhost',
	GIT_COMMITTER_NAME: 'aidd',
};

/** The trees a keep compares: the checkout as it is now, both without `.aidd`. */
export interface Snapshot {
	head: string;
	indexTree: string;
	workingTree: string;
}

export type KeepResult =
	| { kept: KeptWork; kind: 'kept'; snapshot: Snapshot }
	| { kind: 'none'; snapshot: Snapshot }
	| { kind: 'refused'; reason: string };

class KeepRefusal extends Error {}

async function must(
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
	return treeWithoutMetadata(dir, index, 'working');
}

/** The index tree and working tree of the checkout as it is now. Throws KeepRefusal on an index
 * it can't capture, or any failed step. */
async function snapshot(dir: string): Promise<Snapshot> {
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

async function changesBetween(dir: string, from: string, to: string): Promise<KeptChange[]> {
	const args = ['diff-tree', '-r', '-z', '-M', '--name-status', from, to];
	return parseChanges(await must(dir, args, 'listing the kept files'));
}

async function keptWork(
	dir: string,
	pair: { commit: string; index: string },
	trailers: Pick<KeptTrailers, 'records' | 'runId'>,
	head: string,
): Promise<KeptWork> {
	const files = {
		staged: await changesBetween(dir, head, pair.index),
		working: await changesBetween(dir, head, pair.commit),
	};
	const { records, runId } = trailers;
	return { ...pair, files, parent: head, records, ref: keptRefOf(runId), runId };
}

/** Whether an existing kept commit was kept from this same run and branch. */
function sameRun(existing: KeptCommit, trailers: KeptTrailers): boolean {
	return (
		existing.trailers.runId === trailers.runId && existing.trailers.branch === trailers.branch
	);
}

/** Whether an existing kept commit holds exactly this checkout: the same head and both trees. */
function sameCheckout(existing: KeptCommit, now: Snapshot): boolean {
	return (
		existing.parent === now.head &&
		existing.indexParents.join(' ') === now.head &&
		existing.indexTree === now.indexTree &&
		existing.workingTree === now.workingTree
	);
}

/** An existing kept ref is reused only when it was kept from this same run, branch, head and
 * trees, as on a retry after a keep whose removal did not happen. */
async function reuseExisting(
	dir: string,
	ref: string,
	trailers: KeptTrailers,
	now: Snapshot,
): Promise<KeptWork> {
	const existing = await readKeptCommit(dir, ref);
	if (existing === undefined || !sameRun(existing, trailers) || !sameCheckout(existing, now))
		throw new KeepRefusal(`a different kept ref already exists at ${ref}`);
	return keptWork(dir, existing, existing.trailers, now.head);
}

/**
 * Save a worktree's uncommitted source to `refs/aidd/kept/<runId>` before teardown.
 * `none` when nothing outside `.aidd` differs from HEAD; `refused` (the checkout must stay) when
 * any step fails, the index is unmerged, or a different kept ref already exists.
 */
export async function keepUncommittedWork(
	dir: string,
	trailers: KeptTrailers,
): Promise<KeepResult> {
	try {
		const now = await snapshot(dir);
		const headTree = await must(dir, ['rev-parse', `${now.head}^{tree}`], 'reading HEAD');
		if (now.indexTree === headTree && now.workingTree === headTree)
			return { kind: 'none', snapshot: now };
		const ref = keptRefOf(trailers.runId);
		const indexMessage = `aidd: staged state of run ${trailers.runId}`;
		const index = await must(
			dir,
			['commit-tree', now.indexTree, '-p', now.head, '-m', indexMessage],
			'saving the index',
			{ env: KEPT_IDENTITY },
		);
		const commit = await must(
			dir,
			['commit-tree', now.workingTree, '-p', now.head, '-p', index, '-F', '-'],
			'saving the working tree',
			{ env: KEPT_IDENTITY, stdin: keptMessage(trailers) },
		);
		const created = await gitTimed(dir, ['update-ref', ref, commit, '']);
		const kept =
			created.code === 0
				? await keptWork(dir, { commit, index }, trailers, now.head)
				: await reuseExisting(dir, ref, trailers, now);
		return { kept, kind: 'kept', snapshot: now };
	} catch (err) {
		if (err instanceof KeepRefusal) return { kind: 'refused', reason: err.message };
		throw err;
	}
}
