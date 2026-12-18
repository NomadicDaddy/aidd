import { resolve } from 'node:path';

import type {
	ReleaseEvidenceDto,
	ReleaseTagDto,
	ReleaseTagPosition,
} from '../../types/maturity.ts';

import { type GitOutput, runGit } from '../git/runGit.ts';

// The Release evidence stage completes on local tag presence (artifactClassification.ts). This
// module is the separate account of what the tags point at, for the project detail view only, so
// the list keeps its spawn-free read. Every call shares one deadline and goes through the bounded
// runner, whose timeout also stops the git child.

export type GitRunner = (cwd: string, args: string[], timeoutMs: number) => Promise<GitOutput>;

/** The whole lookup's budget, shared by its calls. */
export const RELEASE_EVIDENCE_BUDGET_MS = 5_000;

/** The fleet's version tag convention: `vX.Y.Z`, no prerelease or suffix. */
const VERSION_TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

/** The deploy recipe's marker (`recipes/deploy.json`, "Tag release"). */
const DEPLOY_TAG = /^deploy-\d{8}-\d{6}$/;

const FIELD = '%00';
const TAG_FORMAT = [
	'%(refname:strip=2)',
	'%(objecttype)',
	'%(*objecttype)',
	'%(objectname)',
	'%(*objectname)',
	'%(creatordate:iso-strict)',
].join(FIELD);

class LookupStop extends Error {
	readonly reason: 'git-failed' | 'timed-out';

	constructor(reason: 'git-failed' | 'timed-out') {
		super(reason);
		this.reason = reason;
	}
}

/** A git call already bound to the project folder and the lookup deadline. */
type BoundGit = (args: string[]) => Promise<GitOutput>;

type TagCandidate = Omit<ReleaseTagDto, 'distance' | 'position'>;

type Unavailable = Extract<ReleaseEvidenceDto, { status: 'unavailable' }>;

/**
 * Read the newest local version tag and deployment marker, and where each sits against HEAD.
 * @param projectDir - The project root; it must be its own repository's top level.
 * @param run - The git runner; tests pass one, production uses the bounded `runGit`.
 * @param budgetMs - The whole lookup's time, shared by every call.
 * @returns The two tags with their positions, or `unavailable` with the reason.
 */
export async function readReleaseEvidence(
	projectDir: string,
	run: GitRunner = runGit,
	budgetMs: number = RELEASE_EVIDENCE_BUDGET_MS,
): Promise<ReleaseEvidenceDto> {
	try {
		return await readTags(deadlineGit(projectDir, run, budgetMs), projectDir);
	} catch (err) {
		return {
			reason: err instanceof LookupStop ? err.reason : 'git-failed',
			status: 'unavailable',
		};
	}
}

/**
 * Bind the runner to the project and one deadline: each call gets what is left of the budget.
 * Every call runs with `--no-lazy-fetch`, so a partial clone's missing object is reported as
 * missing instead of being fetched from its promisor remote: these reads stay local.
 * @param projectDir - The folder git runs in.
 * @param run - The git runner.
 * @param budgetMs - The whole lookup's time.
 * @returns The bound call, which throws `timed-out` once the budget is spent.
 */
function deadlineGit(projectDir: string, run: GitRunner, budgetMs: number): BoundGit {
	const deadline = Date.now() + budgetMs;
	return async (args) => {
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw new LookupStop('timed-out');
		const output = await run(projectDir, ['--no-lazy-fetch', ...args], remaining);
		if (output.timedOut) throw new LookupStop('timed-out');
		return output;
	};
}

/**
 * The lookup itself: the repository, its HEAD, then each tag family placed against that HEAD.
 * @param git - The deadline-bound git call.
 * @param projectDir - The project root.
 * @returns The two tags with their positions, or `unavailable` with the reason.
 */
async function readTags(git: BoundGit, projectDir: string): Promise<ReleaseEvidenceDto> {
	const repository = await locateRepository(git, projectDir);
	if ('reason' in repository) return repository;
	const pinned = await readHead(git);
	if ('reason' in pinned) return pinned;
	const { head } = pinned;
	const version = await firstValidTag(git, 'refs/tags/v[0-9]*', '-v:refname', VERSION_TAG);
	const deployment = await firstValidTag(git, 'refs/tags/deploy-*', '-refname', DEPLOY_TAG);
	return {
		deployment: deployment && (await placeTag(git, deployment, head, repository.shallow)),
		head,
		status: 'read',
		version: version && (await placeTag(git, version, head, repository.shallow)),
	};
}

/**
 * Confirm the project folder is its own repository's top level, and whether its history is shallow.
 * @param git - The deadline-bound git call.
 * @param projectDir - The project root.
 * @returns Whether the history is shallow, or why there is no repository to read.
 */
async function locateRepository(
	git: BoundGit,
	projectDir: string,
): Promise<{ shallow: boolean } | Unavailable> {
	const top = await git(['rev-parse', '--show-toplevel', '--is-shallow-repository']);
	if (!top.ok) {
		const notRepository = /not a git repository/i.test(top.stderr);
		return { reason: notRepository ? 'not-a-repository' : 'git-failed', status: 'unavailable' };
	}
	const [topLevel, shallowFlag] = top.stdout.trim().split(/\r?\n/);
	// A folder inside another repository is not a repository of its own, as the presence row
	// (which reads `<project>/.git`) also treats it.
	if (topLevel === undefined || !sameDirectory(topLevel, projectDir)) {
		return { reason: 'not-a-repository', status: 'unavailable' };
	}
	return { shallow: shallowFlag === 'true' };
}

/**
 * HEAD's commit, pinned once for every comparison. `no-head` only for an established unborn HEAD;
 * a HEAD that names a missing or non-commit object, or a detached one that won't resolve, is
 * `git-failed`.
 * @param git - The deadline-bound git call.
 * @returns The commit id, or why there is none.
 */
async function readHead(git: BoundGit): Promise<{ head: string } | Unavailable> {
	const out = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
	const head = out.stdout.trim();
	if (out.ok && head !== '') return { head };
	return { reason: (await isUnborn(git)) ? 'no-head' : 'git-failed', status: 'unavailable' };
}

/**
 * True when HEAD names a local branch that git reports as not existing: a new repository, or an
 * orphan branch beside other history. `show-ref --exists` exits 2 only for a missing ref; a
 * malformed or unreadable one exits 1, which is a lookup error, not an unborn branch.
 * @param git - The deadline-bound git call.
 * @returns Whether HEAD is unborn.
 */
async function isUnborn(git: BoundGit): Promise<boolean> {
	const symbolic = await git(['symbolic-ref', '-q', 'HEAD']);
	const branch = symbolic.stdout.trim();
	if (!symbolic.ok || !branch.startsWith('refs/heads/')) return false;
	const ref = await git(['show-ref', '--exists', branch]);
	return ref.exitCode === 2;
}

/**
 * The first tag in `sort` order whose name follows `shape` and which resolves to a commit. The
 * glob is only a prefilter: `v999-scratch` or a tag on a tree sorts with real versions.
 * @param git - The deadline-bound git call.
 * @param pattern - The for-each-ref pattern for the family.
 * @param sort - The for-each-ref sort key, best first.
 * @param shape - The family's name convention.
 * @returns The tag and its commit, or null when the family has no valid tag.
 */
async function firstValidTag(
	git: BoundGit,
	pattern: string,
	sort: string,
	shape: RegExp,
): Promise<null | TagCandidate> {
	const out = await git(['for-each-ref', `--sort=${sort}`, `--format=${TAG_FORMAT}`, pattern]);
	if (!out.ok) throw new LookupStop('git-failed');
	for (const line of out.stdout.split(/\r?\n/)) {
		const candidate = parseTagLine(line, shape);
		if (candidate) return candidate;
	}
	return null;
}

/**
 * One for-each-ref line as a candidate, when its name follows `shape` and it names a commit.
 * @param line - The NUL-separated fields of TAG_FORMAT.
 * @param shape - The family's name convention.
 * @returns The candidate, or null.
 */
function parseTagLine(line: string, shape: RegExp): null | TagCandidate {
	const [tag, type, peeledType, object, peeledObject, date, extra] = line.split('\0');
	if (tag === undefined || date === undefined || extra !== undefined) return null;
	if (!shape.test(tag) || date === '') return null;
	const target = tagTarget(type, peeledType, object, peeledObject);
	return target && { ...target, date, tag };
}

/**
 * The commit a tag names: its own object for a lightweight tag, the peeled one for an annotated
 * tag. A tag on a tree or blob, or a tag of a tag, names no commit.
 * @param type - The ref's object type.
 * @param peeledType - The peeled object's type, empty for a lightweight tag.
 * @param object - The ref's object id.
 * @param peeledObject - The peeled object id.
 * @returns The commit and the tag's kind, or null.
 */
function tagTarget(
	type: string | undefined,
	peeledType: string | undefined,
	object: string | undefined,
	peeledObject: string | undefined,
): null | Pick<ReleaseTagDto, 'commit' | 'kind'> {
	if (type === 'commit' && object) return { commit: object, kind: 'lightweight' };
	if (type === 'tag' && peeledType === 'commit' && peeledObject) {
		return { commit: peeledObject, kind: 'annotated' };
	}
	return null;
}

/**
 * Place a tag's commit against HEAD. Only identical commits are `at-head`. A shallow history or a
 * failed comparison gives `unknown`, so no ancestry is claimed that git could not establish.
 * @param git - The deadline-bound git call.
 * @param candidate - The tag found for a family.
 * @param head - The pinned HEAD commit.
 * @param shallow - Whether the repository's history is shallow.
 * @returns The tag with its position and distance.
 */
async function placeTag(
	git: BoundGit,
	candidate: TagCandidate,
	head: string,
	shallow: boolean,
): Promise<ReleaseTagDto> {
	if (candidate.commit === head) return { ...candidate, distance: 0, position: 'at-head' };
	if (shallow) return { ...candidate, distance: null, position: 'unknown' };
	const out = await git(['rev-list', '--left-right', '--count', `${candidate.commit}...${head}`]);
	const counts = parseCounts(out);
	if (counts === null) return { ...candidate, distance: null, position: 'unknown' };
	const [position, distance] = positionOf(counts[0], counts[1]);
	return { ...candidate, distance, position };
}

/**
 * `rev-list --left-right --count` output as its two counts.
 * @param out - The rev-list output.
 * @returns Commits only on the tag's side and only on HEAD's, or null when unreadable.
 */
function parseCounts(out: GitOutput): [number, number] | null {
	if (!out.ok) return null;
	const [tagOnly, headOnly, extra] = out.stdout.trim().split(/\s+/).map(Number);
	if (extra !== undefined || !isCount(tagOnly) || !isCount(headOnly)) return null;
	return [tagOnly, headOnly];
}

function isCount(value: number | undefined): value is number {
	return value !== undefined && Number.isInteger(value);
}

function positionOf(tagOnly: number, headOnly: number): [ReleaseTagPosition, null | number] {
	if (tagOnly === 0 && headOnly > 0) return ['before', headOnly];
	if (headOnly === 0 && tagOnly > 0) return ['after', tagOnly];
	if (tagOnly > 0 && headOnly > 0) return ['diverged', null];
	// Distinct ids with no commits between them cannot happen in a full history.
	return ['unknown', null];
}

function sameDirectory(gitPath: string, projectDir: string): boolean {
	const a = resolve(gitPath);
	const b = resolve(projectDir);
	return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
