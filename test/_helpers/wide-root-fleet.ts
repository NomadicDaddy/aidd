import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';

import { testTempDir } from './temp.ts';

/** `git` in `repo`, its output trimmed. */
export function git(repo: string, ...rest: string[]): string {
	const result = spawnSync('git', ['-C', repo, ...rest], { encoding: 'utf8', windowsHide: true });
	return result.stdout.trim();
}

/** A no-project run's own repository beside an app's, under one wider root. */
export async function realFleet(): Promise<{ app: string; root: string; run: string }> {
	const root = await testTempDir('aidd-wide-root-hook-');
	const run = join(root, 'aidd', 'data', 'scheduled-no-project');
	const app = join(root, 'lockstep');
	for (const repo of [run, app]) {
		await mkdir(repo, { recursive: true });
		git(repo, 'init', '-q');
		git(
			repo,
			'-c',
			'user.name=t',
			'-c',
			'user.email=t@t',
			'commit',
			'-q',
			'--allow-empty',
			'-m',
			'init',
		);
	}
	// A program the run writes and starts, which runs git where it is told to.
	const child = [
		'const [repo] = process.argv.slice(2);',
		"const id = ['-c', 'user.name=t', '-c', 'user.email=t@t'];",
		"const r = Bun.spawnSync(['git', '-C', repo, ...id, 'commit', '--allow-empty', '-m', 'child']);",
		"console.log('child git exit', r.exitCode, r.stderr.toString());",
	].join('\n');
	await writeFile(join(run, 'child.ts'), `${child}\n`);
	return { app, root, run };
}

/** The agent's bash tool, run in `run` with the wider `root`. */
export async function bash(command: string, run: string, root: string): Promise<string> {
	return executeTool('bash', JSON.stringify({ command }), run, false, undefined, root);
}
