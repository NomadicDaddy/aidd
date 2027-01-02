import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { closeSession } from '../../cli/src/orchestrator/land/land-session.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { cliRunEnv } from './_helpers/cli-run-env.ts';
import { commitFile, git } from './_helpers/held-run-fixture.ts';
import {
	HOLD,
	joinStep,
	pinNow,
	SESSION,
	sessionProject,
	startStep,
} from './_helpers/held-session-fixture.ts';
import { land } from './_helpers/publishing-fixture.ts';
import { putFile, readText, RULES, share, status } from './_helpers/shared-copies-fixture.ts';
import { startStubProvider, type StubProvider } from './_helpers/stub-provider.ts';

// The shared copies around whole runs. A held session is landed right after its last step, in a
// project that ignores none of the shared files, with no step by hand in between. And the real CLI
// runs an agent, scripted by a stub provider, that commits everything `git add --all` takes.

const RUN_ENTRY = join(import.meta.dir, '_helpers', 'run-cli-without-call-log.ts');
// Dozens of git commands or a whole CLI process each; land-session.test.ts measured such tests at
// up to 6 s unloaded and past the 15 s default on a busy machine.
const wholeRunTimeoutMs = 90_000;

let provider: StubProvider | undefined;
afterEach(() => provider?.stop());

/** Run the CLI as a user whose config shares `source`. */
async function aidd(source: string, args: string[]): Promise<void> {
	const home = await testTempDir('shared-home-');
	await putFile(home, '.aidd/config.json', JSON.stringify({ sharedFiles: [source] }));
	const proc = Bun.spawn(['bun', RUN_ENTRY, ...args], {
		cwd: home,
		env: {
			...cliRunEnv('shared-copies'),
			HOME: home,
			NATIVE_BASE_URL: provider?.baseUrl,
			NATIVE_MODEL: 'stub',
			NATIVE_PROVIDER: 'lmstudio',
			USERPROFILE: home,
		},
		stderr: 'ignore',
		stdout: 'ignore',
		windowsHide: true,
	});
	await proc.exited;
}

function agentThatCommits(): StubProvider {
	const command =
		'echo work > work.txt && git add --all && git -c user.name=t -c user.email=t@example.invalid commit -q -m "feat: work"';
	const done = 'Done.\nAIDD_RESULT: {"directiveCompleted":true}';
	return startStubProvider((turn) =>
		Promise.resolve(turn === 0 ? { command } : { content: done }),
	);
}

describe('shared copies around whole runs', () => {
	test(
		'a held session lands right after it ended, with the copy in the project',
		async () => {
			const projectDir = await sessionProject();
			const source = join(await testTempDir('shared-source-'), 'AGENTS.md');
			await writeFile(source, RULES);
			// Every step of a session copies the shared files before it sets up its worktree.
			expect(await share(projectDir, { sharedFiles: [source] })).toEqual([]);
			const first = await startStep(projectDir, HOLD);
			await commitFile(first.worktree.dir, 'first.txt', 'first\n');
			expect((await first.finish()).mergeStatus).toBe('held');
			await writeFile(source, '# newer rules\n');
			expect(await share(projectDir, { sharedFiles: [source] })).toEqual([]);
			const last = await joinStep(projectDir);
			expect(await status(last.worktree.dir)).toBe('');
			await last.finish();
			const close = { projectDir, reason: 'ended', runId: HOLD, sessionId: SESSION };
			expect((await closeSession(close)).ok).toBe(true);

			const landed = await land({ pin: await pinNow(projectDir), projectDir, root: '' });

			expect(landed.lines.join('\n')).not.toContain('dirty');
			expect(landed.ok).toBe(true);
			expect(existsSync(join(projectDir, 'first.txt'))).toBe(true);
			expect(await readText(projectDir, 'AGENTS.md')).toBe('# newer rules\n');
			expect(await status(projectDir)).toBe('');
		},
		wholeRunTimeoutMs,
	);

	test(
		"a fresh project's copy is hidden in the repository the run creates",
		async () => {
			const root = await testTempDir('shared-fresh-');
			const project = join(root, 'app');
			const source = join(root, 'RULES.md');
			await mkdir(project);
			// aidd's short-lived run files in a folder that isn't ignored can stop `git add --all`
			// (remediation-20270101-run-files-never-stop-an-agents-commit).
			await writeFile(join(project, '.gitignore'), '.aidd/active-runs/\n');
			await writeFile(source, RULES);
			provider = agentThatCommits();

			const directive = ['--directive', '--prompt', 'Add work.txt and commit it.'];
			await aidd(source, [
				...['--cli', 'native', ...directive],
				...['--init-git-after-scaffold', '--project-dir', project],
			]);

			expect(existsSync(join(project, 'RULES.md'))).toBe(true);
			const committed = await git(project, ['ls-files']);
			expect(committed).toContain('work.txt');
			expect(committed).not.toContain('RULES.md');
		},
		wholeRunTimeoutMs,
	);
});
