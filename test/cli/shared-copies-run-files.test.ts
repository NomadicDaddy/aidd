import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { appendFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { closeSession } from '../../cli/src/orchestrator/land/land-session.ts';
import { createRunWorktree } from '../../cli/src/orchestrator/run/worktree-manager.ts';
import { removeRunWorktree } from '../../cli/src/orchestrator/run/worktree-removal.ts';
import { SHARED_COPY_LIST } from '../../shared/src/git/shared-copy-list.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	HOLD,
	pinNow,
	SESSION,
	sessionProject,
	startStep,
} from './_helpers/held-session-fixture.ts';
import { land } from './_helpers/publishing-fixture.ts';
import {
	putFile,
	readText,
	RULES,
	share,
	sharedFixture,
	status,
} from './_helpers/shared-copies-fixture.ts';

// The line that hides a shared copy in the project hides the same path in a run's worktree, where
// aidd copies nothing. A file there is the run's own work, so no step that removes the worktree may
// take it along.

const REF = 'refs/aidd/kept/r1';
const OWN = '# the run wrote this\n';

async function runBesideACopy(files: Record<string, string> = {}) {
	const { project, source } = await sharedFixture(files);
	await share(project, { sharedFiles: [source, { source, target: 'rules/team[1].md' }] });
	const baseDir = join(project, '..', 'wt');
	const worktree = await createRunWorktree(project, 'r1', { baseDir });
	if (worktree === null) throw new Error('the run worktree was not created');
	return { project, worktree };
}

describe("a run's own file at a shared copy's path", () => {
	test('is kept on the ref when its worktree is removed', async () => {
		const { project, worktree } = await runBesideACopy();
		await putFile(worktree.dir, 'AGENTS.md', OWN);
		await putFile(worktree.dir, 'rules/team[1].md', OWN);
		expect(await status(worktree.dir)).toBe('');

		const teardown = await removeRunWorktree(project, worktree, ['rec-1']);

		expect(teardown.kind).toBe('removed');
		const paths = teardown.kept?.files.working.map((change) => change.path).sort();
		expect(paths).toEqual(['AGENTS.md', 'rules/team[1].md']);
		expect(await git(project, ['show', `${REF}:AGENTS.md`])).toBe(OWN.trim());
		expect(await readText(project, 'AGENTS.md')).toBe(RULES);
	});

	test("is kept in a nested .aidd folder too, but not the run's own metadata", async () => {
		const { project, source } = await sharedFixture({ '.gitignore': '/.aidd/\n' });
		const nested = 'docs/.aidd/AGENTS.md';
		await share(project, { sharedFiles: [{ source, target: nested }] });
		const worktree = await createRunWorktree(project, 'r1', {
			baseDir: join(project, '..', 'wt'),
		});
		if (worktree === null) throw new Error('the run worktree was not created');
		await putFile(worktree.dir, nested, OWN);
		await putFile(worktree.dir, '.aidd/notes.md', OWN);

		const teardown = await removeRunWorktree(project, worktree);

		expect(teardown.kept?.files.working.map((change) => change.path)).toEqual([nested]);
	});

	test('is not kept where the project itself ignores it', async () => {
		const { project, worktree } = await runBesideACopy();
		await commitFile(worktree.dir, '.gitignore', 'AGENTS.md\n');
		await git(project, ['merge', '-q', '--ff-only', worktree.branch]);
		await putFile(worktree.dir, 'AGENTS.md', OWN);
		expect(await removeRunWorktree(project, worktree)).toEqual({
			kept: undefined,
			kind: 'removed',
		});
	});

	test("a worktree without one is removed as before, whatever else a person's rules hide", async () => {
		const { project, worktree } = await runBesideACopy();
		await appendFile(join(project, '.git', 'info', 'exclude'), '/mine.txt\n');
		await putFile(worktree.dir, 'mine.txt', 'hidden by a person\n');
		expect(await removeRunWorktree(project, worktree)).toEqual({
			kept: undefined,
			kind: 'removed',
		});
	});

	test("is kept on the ref when aidd's list is gone and only its lines are left", async () => {
		const { project, worktree } = await runBesideACopy();
		await putFile(worktree.dir, 'AGENTS.md', OWN);
		await putFile(worktree.dir, 'rules/team[1].md', OWN);
		await unlink(join(project, '.git', 'info', SHARED_COPY_LIST));

		const teardown = await removeRunWorktree(project, worktree);

		const paths = teardown.kept?.files.working.map((change) => change.path).sort();
		expect(paths).toEqual(['AGENTS.md', 'rules/team[1].md']);
	});

	test("keeps the worktree when aidd's list can't be read", async () => {
		const { project, worktree } = await runBesideACopy();
		await writeFile(join(project, '.git', 'info', SHARED_COPY_LIST), 'not a list\n');
		const teardown = await removeRunWorktree(project, worktree);
		expect(teardown).toMatchObject({ kind: 'kept' });
		expect(existsSync(worktree.dir)).toBe(true);
	});

	test('keeps a held worktree after its landing', async () => {
		const projectDir = await sessionProject();
		const source = join(await testTempDir('shared-source-'), 'AGENTS.md');
		await writeFile(source, RULES);
		await share(projectDir, { sharedFiles: [source] });
		const step = await startStep(projectDir, HOLD);
		await commitFile(step.worktree.dir, 'first.txt', 'first\n');
		await putFile(step.worktree.dir, 'AGENTS.md', OWN);
		await step.finish();
		await closeSession({ projectDir, reason: 'ended', runId: HOLD, sessionId: SESSION });

		const landed = await land({ pin: await pinNow(projectDir), projectDir, root: '' });

		expect(landed.ok).toBe(true);
		expect(landed.lines.join('\n')).toContain('the run left AGENTS.md there');
		expect(await readText(step.worktree.dir, 'AGENTS.md')).toBe(OWN);
	}, 90_000);
});
