// Work a run's teardown kept on `refs/aidd/kept/<runId>` (worktree-keep.ts), uncommitted source or
// commits only its run branch held: its shape, the trailers that make the ref self-describing, and
// reading it back. The trailers are data only:
// they are parsed as plain `Key: value` lines, never run or interpolated into a command, and a ref
// is trusted only when its run trailer matches its own name and its commits have the kept shape
// (W's parents are the run head and I, and I's only parent is the run head).

import { gitTimed } from './git-timed.ts';

/** Where kept work lives: outside `refs/aidd-checkpoints/`, so checkpoint pruning never reaches it. */
export const KEPT_REF_PREFIX = 'refs/aidd/kept/';

/** One changed path in a kept snapshot, read back from the saved trees. */
export interface KeptChange {
	from?: string | undefined;
	path: string;
	/** git's status letter: A, M, D, R (rename), C (copy), T (type change). */
	status: string;
}

export interface KeptWork {
	/** W, the working commit the ref names. */
	commit: string;
	files: { staged: KeptChange[]; working: KeptChange[] };
	/** I, W's second parent: exactly what was staged. */
	index: string;
	/** The run head: W's first parent and I's only parent. */
	parent: string;
	records: string[];
	ref: string;
	runId: string;
}

/** What W's message records, so the ref can be found and checked without a ledger line. */
export interface KeptTrailers {
	branch: string;
	keptAt: string;
	records: string[];
	runId: string;
	worktree: string;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The kept ref for a run. A run id that couldn't be a single ref component is refused. */
export function keptRefOf(runId: string): string {
	if (!RUN_ID.test(runId) || runId.includes('..') || runId.endsWith('.lock'))
		throw new Error(`run id ${JSON.stringify(runId)} cannot name a kept ref`);
	return `${KEPT_REF_PREFIX}${runId}`;
}

const TRAILER_KEYS = {
	branch: 'Aidd-Branch',
	keptAt: 'Aidd-Kept-At',
	records: 'Aidd-Records',
	runId: 'Aidd-Kept-Run',
	worktree: 'Aidd-Worktree',
} as const;

/** One line per value; a value is never allowed to start another line. */
function oneLine(value: string): string {
	return value.replace(/[\r\n]+/g, ' ');
}

/** What a keep saved: source the run never committed, or only commits its branch alone held. */
export type KeptKind = 'commits' | 'uncommitted work';

export function keptMessage(trailers: KeptTrailers, kind: KeptKind): string {
	const records = trailers.records.length === 0 ? 'none' : trailers.records.join(',');
	return [
		`aidd: ${kind} kept from run ${oneLine(trailers.runId)}`,
		'',
		`${TRAILER_KEYS.runId}: ${oneLine(trailers.runId)}`,
		`${TRAILER_KEYS.branch}: ${oneLine(trailers.branch)}`,
		`${TRAILER_KEYS.worktree}: ${oneLine(trailers.worktree)}`,
		`${TRAILER_KEYS.records}: ${oneLine(records)}`,
		`${TRAILER_KEYS.keptAt}: ${oneLine(trailers.keptAt)}`,
		'',
	].join('\n');
}

/** Every `Key: value` line of a commit message, as plain data. */
function messageFields(message: string): Map<string, string> {
	const values = new Map<string, string>();
	for (const line of message.split('\n')) {
		const at = line.indexOf(': ');
		if (at > 0) values.set(line.slice(0, at), line.slice(at + 2).trim());
	}
	return values;
}

function parseTrailers(message: string): KeptTrailers | undefined {
	const values = messageFields(message);
	const runId = values.get(TRAILER_KEYS.runId);
	const branch = values.get(TRAILER_KEYS.branch);
	const records = values.get(TRAILER_KEYS.records);
	if (runId === undefined || branch === undefined || records === undefined) return undefined;
	return {
		branch,
		keptAt: values.get(TRAILER_KEYS.keptAt) ?? '',
		records: records === 'none' ? [] : records.split(',').filter((id) => id !== ''),
		runId,
		worktree: values.get(TRAILER_KEYS.worktree) ?? '',
	};
}

/** `git diff-tree -z --name-status -M` output, NUL-split; renames and copies carry both paths. */
export function parseChanges(raw: string): KeptChange[] {
	const fields = raw.split('\0').filter((field) => field !== '');
	const changes: KeptChange[] = [];
	for (let at = 0; at < fields.length;) {
		const status = fields[at]!.charAt(0);
		if (status === 'R' || status === 'C') {
			changes.push({ from: fields[at + 1]!, path: fields[at + 2]!, status });
			at += 3;
		} else {
			changes.push({ path: fields[at + 1]!, status });
			at += 2;
		}
	}
	return changes;
}

interface CommitObject {
	message: string;
	parents: string[];
	tree: string;
}

async function readCommit(dir: string, rev: string): Promise<CommitObject | undefined> {
	const result = await gitTimed(dir, ['cat-file', 'commit', rev]);
	if (result.code !== 0) return undefined;
	const [header = '', ...rest] = result.stdout.split('\n\n');
	const lines = header.split('\n');
	const tree = lines.find((line) => line.startsWith('tree '))?.slice(5);
	const parents = lines.filter((l) => l.startsWith('parent ')).map((l) => l.slice(7));
	return tree === undefined ? undefined : { message: rest.join('\n\n'), parents, tree };
}

export interface KeptCommit {
	commit: string;
	index: string;
	indexParents: string[];
	indexTree: string;
	parent: string;
	trailers: KeptTrailers;
	workingTree: string;
}

/** A kept ref read back, or undefined when it isn't a W/I pair with trailers. */
export async function readKeptCommit(dir: string, ref: string): Promise<KeptCommit | undefined> {
	const commitSha = await gitTimed(dir, ['rev-parse', '--verify', `${ref}^{commit}`]);
	if (commitSha.code !== 0) return undefined;
	const working = await readCommit(dir, commitSha.stdout);
	if (working === undefined || working.parents.length !== 2) return undefined;
	const [parent, index] = working.parents as [string, string];
	const staged = await readCommit(dir, index);
	const trailers = parseTrailers(working.message);
	if (staged === undefined || trailers === undefined) return undefined;
	return {
		commit: commitSha.stdout,
		index,
		indexParents: staged.parents,
		indexTree: staged.tree,
		parent,
		trailers,
		workingTree: working.tree,
	};
}

export type FoundKeptWork =
	| { commit: KeptCommit; kind: 'verified'; ref: string }
	| { kind: 'unverified'; reason: string; ref: string };

/** Every `refs/aidd/kept/*` in the project, each checked against its own name and shape. */
export async function findKeptWork(projectDir: string): Promise<FoundKeptWork[]> {
	const listed = await gitTimed(projectDir, [
		'for-each-ref',
		'--format=%(refname)',
		KEPT_REF_PREFIX,
	]);
	if (listed.code !== 0) return [];
	const refs = listed.stdout
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
	const found: FoundKeptWork[] = [];
	for (const ref of refs) {
		const commit = await readKeptCommit(projectDir, ref);
		const name = ref.slice(KEPT_REF_PREFIX.length);
		if (commit === undefined)
			found.push({ kind: 'unverified', reason: 'it is not a kept W/I pair', ref });
		else if (commit.trailers.runId !== name)
			found.push({ kind: 'unverified', reason: 'its run trailer names another run', ref });
		else if (commit.indexParents.length !== 1 || commit.indexParents[0] !== commit.parent)
			found.push({
				kind: 'unverified',
				reason: 'its commits do not have the kept shape',
				ref,
			});
		else found.push({ commit, kind: 'verified', ref });
	}
	return found;
}
