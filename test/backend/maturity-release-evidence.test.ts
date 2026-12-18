import { describe, expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { GitRunner } from '../../backend/src/services/maturity/releaseEvidence.ts';
import type { ReleaseEvidenceDto, ReleaseTagDto } from '../../backend/src/types/maturity.ts';

import { runGit } from '../../backend/src/services/git/runGit.ts';
import { readReleaseEvidence } from '../../backend/src/services/maturity/releaseEvidence.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// The Release evidence stage's detail lines come from real local tags: these fixtures are real
// repositories, so peeling, packed refs, version sort and ancestry are git's own answers.

const COMMIT_DATE = '2026-11-01T10:00:00Z';
const TAG_DATE = '2026-11-30T12:00:00Z';

async function git(dir: string, args: string[], stdin?: string): Promise<string> {
	const proc = Bun.spawn(['git', '-C', dir, ...args], {
		env: { ...process.env, GIT_AUTHOR_DATE: COMMIT_DATE, GIT_COMMITTER_DATE: COMMIT_DATE },
		stderr: 'pipe',
		stdin: stdin === undefined ? 'ignore' : new TextEncoder().encode(stdin),
		stdout: 'pipe',
		windowsHide: true,
	});
	const out = await new Response(proc.stdout).text();
	if ((await proc.exited) !== 0) throw new Error(`git ${args.join(' ')} failed`);
	return out.trim();
}

async function repo(): Promise<string> {
	const dir = await testTempDir('aidd-release-evidence-');
	await git(dir, ['init', '-q']);
	await git(dir, ['config', 'user.email', 'test@aidd.local']);
	await git(dir, ['config', 'user.name', 'aidd test']);
	await git(dir, ['config', 'commit.gpgsign', 'false']);
	await git(dir, ['config', 'tag.gpgsign', 'false']);
	return dir;
}

async function commit(dir: string, name: string): Promise<string> {
	await writeFile(join(dir, `${name}.txt`), name);
	await git(dir, ['add', '-A']);
	await git(dir, ['commit', '-q', '--no-verify', '-m', name]);
	return await git(dir, ['rev-parse', 'HEAD']);
}

/** An annotated tag whose tagger date is TAG_DATE, unlike the commit dates. */
async function annotatedTag(dir: string, tag: string, target: string): Promise<void> {
	const proc = Bun.spawn(['git', '-C', dir, 'tag', '-a', tag, '-m', tag, target], {
		env: { ...process.env, GIT_COMMITTER_DATE: TAG_DATE },
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if ((await proc.exited) !== 0) throw new Error(`git tag -a ${tag} failed`);
}

function read(evidence: ReleaseEvidenceDto): Extract<ReleaseEvidenceDto, { status: 'read' }> {
	if (evidence.status !== 'read') throw new Error(`lookup unavailable: ${evidence.reason}`);
	return evidence;
}

function brief(tag: null | ReleaseTagDto) {
	return tag && { distance: tag.distance, kind: tag.kind, position: tag.position, tag: tag.tag };
}

describe('release evidence: what the local tags point at', () => {
	test('skips invalid higher candidates, reads packed annotated tags, and ignores unrelated tags', async () => {
		const dir = await repo();
		try {
			await commit(dir, 'one');
			const two = await commit(dir, 'two');
			await annotatedTag(dir, 'v1.1.0', two);
			const three = await commit(dir, 'three');
			const head = await commit(dir, 'four');
			await git(dir, ['tag', 'v1.0.0', 'HEAD~3']);
			await git(dir, ['tag', 'deploy-20261201-101500', three]);
			await git(dir, ['pack-refs', '--all']);
			const tree = await git(dir, ['rev-parse', 'HEAD^{tree}']);
			// Names the prefilter lets through but the convention rejects, a version and a deploy
			// marker on a tree, and 250 unrelated tags: each would win a sort or fill a cap.
			const junk = [
				`create refs/tags/v999-scratch ${head}`,
				`create refs/tags/v5.0.0 ${tree}`,
				`create refs/tags/deploy-20991231-000000 ${tree}`,
				`create refs/tags/deploy-latest ${head}`,
				...Array.from(
					{ length: 250 },
					(_, i) => `create refs/tags/v9.9.9-scratch-${i} ${head}`,
				),
				...Array.from(
					{ length: 250 },
					(_, i) => `create refs/tags/zz-unrelated-${i} ${head}`,
				),
			];
			await git(dir, ['update-ref', '--stdin'], `${junk.join('\n')}\n`);

			const evidence = read(await readReleaseEvidence(dir));
			expect(evidence.head).toBe(head);
			expect(brief(evidence.version)).toEqual({
				distance: 2,
				kind: 'annotated',
				position: 'before',
				tag: 'v1.1.0',
			});
			expect(evidence.version?.commit).toBe(two);
			expect(evidence.version?.date.startsWith('2026-11-30')).toBe(true);
			expect(brief(evidence.deployment)).toEqual({
				distance: 1,
				kind: 'lightweight',
				position: 'before',
				tag: 'deploy-20261201-101500',
			});
			expect(evidence.deployment?.commit).toBe(three);
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a lightweight tag on HEAD is at HEAD, dated by its commit; v10 sorts above v9', async () => {
		const dir = await repo();
		try {
			await commit(dir, 'one');
			await git(dir, ['tag', 'v9.0.0']);
			await git(dir, ['tag', 'v10.0.0']);
			const evidence = read(await readReleaseEvidence(dir));
			expect(brief(evidence.version)).toEqual({
				distance: 0,
				kind: 'lightweight',
				position: 'at-head',
				tag: 'v10.0.0',
			});
			expect(evidence.version?.date.startsWith('2026-11-01')).toBe(true);
			expect(evidence.deployment).toBeNull();
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a tag on a side branch has diverged, with no distance claimed', async () => {
		const dir = await repo();
		try {
			await commit(dir, 'base');
			await git(dir, ['checkout', '-q', '-b', 'side']);
			await commit(dir, 'side');
			await git(dir, ['tag', 'v2.0.0']);
			await git(dir, ['checkout', '-q', '-']);
			await commit(dir, 'main');
			const evidence = read(await readReleaseEvidence(dir));
			expect(brief(evidence.version)).toEqual({
				distance: null,
				kind: 'lightweight',
				position: 'diverged',
				tag: 'v2.0.0',
			});
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a tag ahead of an older checkout is after HEAD', async () => {
		const dir = await repo();
		try {
			const first = await commit(dir, 'one');
			await commit(dir, 'two');
			await commit(dir, 'three');
			await git(dir, ['tag', 'v3.0.0']);
			await git(dir, ['checkout', '-q', '--detach', first]);
			const evidence = read(await readReleaseEvidence(dir));
			expect(brief(evidence.version)).toEqual({
				distance: 2,
				kind: 'lightweight',
				position: 'after',
				tag: 'v3.0.0',
			});
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a shallow history shows the commit and claims no position', async () => {
		const dir = await repo();
		try {
			const first = await commit(dir, 'one');
			await git(dir, ['tag', 'v1.0.0', first]);
			const second = await commit(dir, 'two');
			await commit(dir, 'three');
			await writeFile(join(dir, '.git', 'shallow'), `${second}\n`);
			const evidence = read(await readReleaseEvidence(dir));
			expect(evidence.version?.commit).toBe(first);
			expect(evidence.version?.position).toBe('unknown');
			expect(evidence.version?.distance).toBeNull();
		} finally {
			await removeTempTree(dir);
		}
	});

	test('no tags is a successful read with nothing found', async () => {
		const dir = await repo();
		try {
			await commit(dir, 'one');
			const evidence = read(await readReleaseEvidence(dir));
			expect(evidence.version).toBeNull();
			expect(evidence.deployment).toBeNull();
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a folder that is not its own repository, and one with no commits, are unavailable', async () => {
		const plain = await testTempDir('aidd-release-evidence-plain-');
		const empty = await repo();
		try {
			expect(await readReleaseEvidence(plain)).toEqual({
				reason: 'not-a-repository',
				status: 'unavailable',
			});
			expect(await readReleaseEvidence(empty)).toEqual({
				reason: 'no-head',
				status: 'unavailable',
			});
		} finally {
			await removeTempTree(plain);
			await removeTempTree(empty);
		}
	});

	test('a branch ref naming a missing commit, or malformed, is a git failure, not an unborn branch', async () => {
		for (const content of [`${'1234567890'.repeat(4)}\n`, 'garbage\n']) {
			const dir = await repo();
			try {
				await commit(dir, 'one');
				const branch = await git(dir, ['symbolic-ref', 'HEAD']);
				await writeFile(join(dir, '.git', branch), content);
				expect(await readReleaseEvidence(dir)).toEqual({
					reason: 'git-failed',
					status: 'unavailable',
				});
			} finally {
				await removeTempTree(dir);
			}
		}
	});

	test('only an explicit missing-ref answer makes an unborn branch', async () => {
		// A ref that symbolic-ref accepts but show-ref cannot read (exit 1) has no portable real
		// fixture, so this runner scripts git's answers; each case differs only in show-ref's exit.
		function scripted(showRefExit: number, branch = 'refs/heads/main'): GitRunner {
			return (_cwd, args) => {
				const answer = (exitCode: number, stdout = '') =>
					Promise.resolve({
						exitCode,
						ok: exitCode === 0,
						stderr: '',
						stdout,
						timedOut: false,
					});
				if (args.includes('--show-toplevel')) return answer(0, 'unused\nfalse\n');
				if (args.includes('HEAD^{commit}')) return answer(1);
				if (args.includes('symbolic-ref')) return answer(0, `${branch}\n`);
				if (args.includes('show-ref')) return answer(showRefExit);
				return answer(128);
			};
		}
		const unavailable = (
			reason: Extract<ReleaseEvidenceDto, { status: 'unavailable' }>['reason'],
		): ReleaseEvidenceDto => ({ reason, status: 'unavailable' });
		expect(await readReleaseEvidence('unused', scripted(2))).toEqual(unavailable('no-head'));
		expect(await readReleaseEvidence('unused', scripted(1))).toEqual(unavailable('git-failed'));
		expect(await readReleaseEvidence('unused', scripted(0))).toEqual(unavailable('git-failed'));
		expect(
			await readReleaseEvidence('unused', scripted(2, 'refs/remotes/origin/main')),
		).toEqual(unavailable('git-failed'));
	});

	test('an orphan branch beside other history is the current branch having no commits', async () => {
		const dir = await repo();
		try {
			await annotatedTag(dir, 'v1.0.0', await commit(dir, 'one'));
			await git(dir, ['checkout', '-q', '--orphan', 'fresh']);
			expect(await readReleaseEvidence(dir)).toEqual({
				reason: 'no-head',
				status: 'unavailable',
			});
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a partial clone never fetches a missing object from its promisor remote', async () => {
		const dir = await repo();
		const calls: { args: string[]; stderr: string }[] = [];
		const recording: GitRunner = async (cwd, args, timeoutMs) => {
			const output = await runGit(cwd, args, timeoutMs);
			calls.push({ args, stderr: output.stderr });
			return output;
		};
		try {
			await annotatedTag(dir, 'v1.0.0', await commit(dir, 'one'));
			// The tag object is missing. Reading its type in a promisor clone makes ordinary git
			// fetch it from the remote, whose failure lands on stderr (checked by hand on git 2.56).
			const tagObject = await git(dir, ['rev-parse', 'v1.0.0']);
			await rm(join(dir, '.git', 'objects', tagObject.slice(0, 2), tagObject.slice(2)));
			await git(dir, ['config', 'core.repositoryformatversion', '1']);
			await git(dir, ['config', 'extensions.partialClone', 'origin']);
			await git(dir, ['remote', 'add', 'origin', join(dir, 'no-such-remote')]);
			await git(dir, ['config', 'remote.origin.promisor', 'true']);

			expect(await readReleaseEvidence(dir, recording)).toEqual({
				reason: 'git-failed',
				status: 'unavailable',
			});
			expect(calls.some((call) => call.args.includes('for-each-ref'))).toBe(true);
			for (const call of calls) {
				expect(call.args[0]).toBe('--no-lazy-fetch');
				expect(call.stderr).not.toMatch(/remote|fetch/i);
			}
		} finally {
			await removeTempTree(dir);
		}
	});

	test('one deadline bounds the whole lookup, and a git failure is not "no tags"', async () => {
		const budgets: number[] = [];
		const neverAnswers: GitRunner = (_cwd, _args, timeoutMs) => {
			budgets.push(timeoutMs);
			return new Promise((resolve) => {
				setTimeout(
					() =>
						resolve({
							exitCode: null,
							ok: false,
							stderr: '',
							stdout: '',
							timedOut: true,
						}),
					timeoutMs,
				);
			});
		};
		const started = Date.now();
		expect(await readReleaseEvidence('unused', neverAnswers, 200)).toEqual({
			reason: 'timed-out',
			status: 'unavailable',
		});
		expect(Date.now() - started).toBeLessThan(1_000);
		expect(budgets).toHaveLength(1);
		expect(budgets[0]).toBeLessThanOrEqual(200);

		const broken: GitRunner = () =>
			Promise.resolve({
				exitCode: null,
				ok: false,
				stderr: 'git: not found',
				stdout: '',
				timedOut: false,
			});
		expect(await readReleaseEvidence('unused', broken)).toEqual({
			reason: 'git-failed',
			status: 'unavailable',
		});
	});
});
