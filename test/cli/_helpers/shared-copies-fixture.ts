// A project a run copies the configured shared files into, through the code a run's setup uses.

import type { RunPlan } from 'aidd-shared/plan/types';

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { copySharedInputs, type SharedInputs } from '../../../cli/src/metadata/shared-inputs.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { git } from './run-close-fixture.ts';

export const RULES = '# workspace rules\n';

export interface SharedFixture {
	project: string;
	/** The shared AGENTS.md outside the project. */
	source: string;
}

export async function putFile(root: string, path: string, text: string): Promise<void> {
	await mkdir(dirname(join(root, path)), { recursive: true });
	await writeFile(join(root, path), text);
}

export function readText(root: string, path: string): Promise<string> {
	return readFile(join(root, path), 'utf8');
}

/** A committed repository holding `files`, and a shared AGENTS.md beside it. */
export async function sharedFixture(files: Record<string, string> = {}): Promise<SharedFixture> {
	const root = await testTempDir('shared-copies-');
	const project = join(root, 'project');
	await putFile(root, 'AGENTS.md', RULES);
	await putFile(project, 'app.ts', 'export {};\n');
	for (const [path, text] of Object.entries(files)) await putFile(project, path, text);
	await git(project, ['init', '-q', '-b', 'main']);
	await git(project, ['config', 'user.name', 'Shared test']);
	await git(project, ['config', 'user.email', 'shared@example.invalid']);
	await commitAll(project);
	return { project, source: join(root, 'AGENTS.md') };
}

export async function commitAll(project: string): Promise<void> {
	await git(project, ['add', '--all']);
	await git(project, ['commit', '-q', '-m', 'files']);
}

/** Every change git shows, each untracked file by itself. */
export function status(project: string): Promise<string> {
	return git(project, ['status', '--porcelain', '--untracked-files=all']);
}

export async function excludeText(project: string): Promise<string> {
	const file = join(project, '.git', 'info', 'exclude');
	return existsSync(file) ? readFile(file, 'utf8') : '';
}

/** Copies the shared inputs as a run's setup does, and returns the warnings it printed. */
export async function share(
	projectDir: string,
	inputs: SharedInputs,
	phase = 'coding',
): Promise<string[]> {
	const warnings: string[] = [];
	const realWarn = console.warn;
	console.warn = (...args: unknown[]): void => {
		warnings.push(args.map(String).join(' '));
	};
	try {
		await copySharedInputs({ projectDir, prompt: { phase } } as RunPlan, inputs);
	} finally {
		console.warn = realWarn;
	}
	return warnings;
}
