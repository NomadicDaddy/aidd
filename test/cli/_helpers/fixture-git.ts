import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { describeGitFailure, type GitOutcome } from '../../_helpers/release-capture.ts';

async function git(projectDir: string, args: string[]): Promise<GitOutcome> {
	const proc = Bun.spawn(['git', '-C', projectDir, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	const signalCode = proc.signalCode === null ? null : String(proc.signalCode);
	return { exitCode: proc.exitCode, signalCode, stderr, stdout };
}

/** Whether HEAD resolves and which lock files exist, read right after a git step failed. */
async function repositoryState(projectDir: string): Promise<string> {
	const head = await git(projectDir, ['rev-parse', '--verify', 'HEAD']);
	const entries = await readdir(join(projectDir, '.git'), { recursive: true }).catch(() => null);
	const locks = entries?.filter((entry) => entry.endsWith('.lock')).join(', ');
	return [
		`HEAD: ${head.exitCode === 0 ? head.stdout.trim() : `does not resolve (${head.stderr.trim()})`}`,
		`lock files: ${locks === undefined ? 'could not list .git' : locks || 'none'}`,
	].join('\n');
}

/**
 * Runs one git step of a fixture and returns its output. A failure names everything there is to
 * know about it: a git that another process ended on Windows exits with 1 and says nothing.
 */
export async function runGit(projectDir: string, args: string[]): Promise<string> {
	const result = await git(projectDir, args);
	if (result.exitCode === 0) return result.stdout;
	throw new Error(`${describeGitFailure(args, result)}\n${await repositoryState(projectDir)}`);
}
