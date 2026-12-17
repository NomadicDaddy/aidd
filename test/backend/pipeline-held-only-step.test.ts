import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { closeSession } from '../../cli/src/orchestrator/land/land-session.ts';
import { writeHeldPinFile } from '../../shared/src/runs/held-pin-file.ts';
import { heldWorktrees } from '../../shared/src/runs/held-session.ts';
import { commitFile, git } from '../cli/_helpers/held-run-fixture.ts';
import { land } from '../cli/_helpers/publishing-fixture.ts';
import {
	coding,
	ended,
	endRun,
	FAILED,
	type HeldPipeline,
	holdWork,
	landFixture,
	launched,
	pinOf,
	withHeldPipeline,
} from './_helpers/held-pipeline.ts';
import { waitFor } from './_helpers/pipeline-stop-harness.ts';

// A step marked `whenHeld: only` documents what a held session did
// (worktree-hold-panel-and-recipe-stamp). It runs only once something is held, and is told where the
// held branch left main, so nobody else's commits are in its range. The git work here is real.

const document = coding('document', {
	configJson: { prompt: 'document --since {heldBase}' },
	whenHeld: 'only',
});
const RECIPE = { id: 'fix', name: 'Fix', steps: [coding('fix'), document] };
const FIX = { file: 'fix.txt', record: 'one' };
const NOTES = { file: 'CHANGELOG.md', record: 'two' };

const mainHead = (h: HeldPipeline) => git(h.projectDir, ['rev-parse', 'main']);

async function stepOf(h: HeldPipeline, sessionId: string, name: string) {
	const row = (await h.steps(sessionId)).find(({ stepName }) => stepName === name);
	return { said: row?.errorMessage ?? row?.outputSummary ?? '', status: row?.status };
}

async function noWork(h: HeldPipeline, id: string, sessionId: string): Promise<void> {
	await endRun(h, id, sessionId, { exitCode: 0, status: 'completed', stopReason: 'no_work' });
}

describe('a step that runs only when something is held', () => {
	test('is skipped when nothing was, and other people’s work stays as it was', async () => {
		await withHeldPipeline(async (h) => {
			const theirs = await commitFile(h.projectDir, 'theirs.txt', 'committed\n');
			await writeFile(join(h.projectDir, 'file.txt'), 'not committed\n');
			const steps = [coding('fix'), coding('check'), document];
			const session = await h.launch({ ...RECIPE, steps }, true);
			for (const nth of [1, 2]) {
				await launched(h, nth);
				await noWork(h, `run_${nth}`, session.id);
			}
			await ended(h, session.id, 'completed');

			expect(h.runs.options).toHaveLength(2);
			expect(await stepOf(h, session.id, 'document')).toEqual({
				said: 'Skipped: this session held nothing.',
				status: 'skipped',
			});
			expect(await mainHead(h)).toBe(theirs);
			expect(await git(h.projectDir, ['status', '--porcelain'])).toBe('M file.txt');
			expect(await readFile(join(h.projectDir, 'file.txt'), 'utf8')).toBe('not committed\n');
			expect(await heldWorktrees(h.projectDir)).toEqual([]);
			expect(await git(h.projectDir, ['branch', '--format=%(refname:short)'])).toBe('main');
		});
	}, 60_000);

	test('is skipped in a session that doesn’t hold, which runs the rest as before', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(RECIPE);
			await launched(h, 1);
			await endRun(h, 'run_1', session.id, { exitCode: 0, status: 'completed' });
			await ended(h, session.id, 'completed');
			expect(h.runs.options).toHaveLength(1);
			expect(await stepOf(h, session.id, 'document')).toEqual({
				said: 'Skipped: only a session that holds its work runs this step.',
				status: 'skipped',
			});
		});
	}, 60_000);

	test('joins the hold with the branch’s own base, whatever main did before or since', async () => {
		await withHeldPipeline(async (h) => {
			const before = await commitFile(h.projectDir, 'before.txt', 'not documented yet\n');
			const session = await h.launch(RECIPE, true);
			await launched(h, 1);
			const fix = await holdWork(h, 1, FIX, async () => {
				await commitFile(h.projectDir, 'after.txt', 'landed meanwhile\n');
			});
			await launched(h, 2);
			expect(h.runs.requests[1]?.prompt).toContain(`document --since ${before}`);
			expect(h.runs.options[1]?.hold).toMatchObject({ pin: { head: fix } });
			const { dir } = await pinOf(h);
			expect(await git(dir, ['log', '--format=%s', `${before}..HEAD`])).toBe('add fix.txt');
			const notes = await holdWork(h, 2, NOTES);
			await ended(h, session.id, 'completed');
			expect((await pinOf(h)).head).toBe(notes);
			expect(await git(h.projectDir, ['log', '-1', '--format=%s', 'main'])).toBe(
				'add after.txt',
			);
		});
	}, 60_000);

	test('gives the base to a step nested in a recipe that runs only when held', async () => {
		await withHeldPipeline(async (h) => {
			const steps = [
				coding('document', { configJson: { prompt: 'document --since {heldBase}' } }),
			];
			await h.recipeService.writeRecipe({ id: 'docs', name: 'docs', parameters: [], steps });
			const docs = coding('docs', {
				configJson: { recipeName: 'docs' },
				stepType: 'recipe-ref',
			});
			const session = await h.launch(
				{ ...RECIPE, steps: [coding('fix'), { ...docs, whenHeld: 'only' as const }] },
				true,
			);
			await launched(h, 1);
			await holdWork(h, 1, FIX);
			await launched(h, 2);
			const { base } = await pinOf(h);
			expect(h.runs.requests[1]?.prompt).toContain(`document --since ${base}`);
			await holdWork(h, 2, NOTES);
			await ended(h, session.id, 'completed');
		});
	}, 60_000);

	test('leaves the fix held and ready to land when it fails', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(RECIPE, true);
			await launched(h, 1);
			const fix = await holdWork(h, 1, FIX);
			await launched(h, 2);
			await endRun(h, 'run_2', session.id, FAILED);
			await ended(h, session.id, 'completed_with_failures');
			const pin = await pinOf(h);
			expect(pin.head).toBe(fix);
			await land(landFixture(h, pin), fix);
			expect(await mainHead(h)).toBe(fix);
		});
	}, 60_000);
});

describe('{heldBase}', () => {
	// The fix is held, then `change` happens before the next step starts.
	async function documentAfter(
		change: (h: HeldPipeline, dir: string) => Promise<unknown>,
		check: (said: string, h: HeldPipeline) => Promise<void> | void,
		runsThen = 1,
	): Promise<void> {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(RECIPE, true);
			await launched(h, 1);
			await holdWork(h, 1, FIX, async () => {
				await change(h, (await pinOf(h)).dir);
			});
			if (runsThen === 2) await launched(h, 2);
			else await ended(h, session.id, 'completed_with_failures');
			expect(h.runs.options).toHaveLength(runsThen);
			if (runsThen === 2) return;
			const { said, status } = await stepOf(h, session.id, 'document');
			expect(status).toBe('failed');
			await check(said, h);
		});
	}
	const setBase = async (h: HeldPipeline, base: string) =>
		writeHeldPinFile(h.projectDir, { ...(await pinOf(h)), base });

	test('is refused when its commit is missing', async () => {
		await documentAfter(
			(h) => setBase(h, 'f'.repeat(40)),
			(said) => expect(said).toContain("can't be found"),
		);
	}, 60_000);

	test('is refused when the branch doesn’t start from it', async () => {
		await documentAfter(
			async (h) => setBase(h, await commitFile(h.projectDir, 'after.txt', 'main only\n')),
			(said) => expect(said).toContain('no longer starts from'),
		);
	}, 60_000);

	test('is refused when the worktree has uncommitted source changes', async () => {
		await documentAfter(
			(_h, dir) => writeFile(join(dir, 'half.txt'), 'half\n'),
			(said) => expect(said).toContain('has uncommitted changes'),
		);
	}, 60_000);

	test('is given when only tracked .aidd files changed', async () => {
		await documentAfter(
			async (_h, dir) => {
				await mkdir(join(dir, '.aidd'), { recursive: true });
				await writeFile(join(dir, '.aidd/left.json'), '{}\n');
				await git(dir, ['add', '-f', '--', '.aidd/left.json']);
				expect(await git(dir, ['status', '--porcelain'])).toContain('.aidd/left.json');
			},
			() => undefined,
			2,
		);
	}, 60_000);

	test('is refused when a person closed the hold', async () => {
		await documentAfter(
			async (h) => {
				const pin = await pinOf(h);
				await closeSession({
					projectDir: h.projectDir,
					reason: 'not coming back',
					runId: 'run_1',
					sessionId: pin.session ?? '',
				});
			},
			(said) => expect(said).toContain('was closed by a person: not coming back'),
		);
	}, 60_000);

	// The session can't close a hold it can't read, so it stays closing until a person fixes the pin.
	test('is refused, on the step’s own row, when the pin can’t be read', async () => {
		await withHeldPipeline(async (h) => {
			const session = await h.launch(RECIPE, true);
			await launched(h, 1);
			const pinFile = join(h.projectDir, '.git/aidd/held/run_1.json');
			await holdWork(h, 1, FIX, () => writeFile(pinFile, 'not a pin'));
			await waitFor(
				async () => (await stepOf(h, session.id, 'document')).status === 'failed',
				'the step to fail',
			);
			expect((await stepOf(h, session.id, 'document')).said).toContain('JSON Parse error');
			expect(h.runs.options).toHaveLength(1);
			expect((await h.session(session.id))?.hold).toBe('closing');
			await rm(pinFile);
		});
	}, 60_000);
});
