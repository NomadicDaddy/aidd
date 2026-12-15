import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { Feature } from 'aidd-shared/metadata/features';
import type { RunPlan } from 'aidd-shared/plan/types';

import { FileAiddStore } from 'aidd-shared/metadata/store';

import type { RunAccumulator } from '../../../cli/src/orchestrator/run/types.ts';

import { createRunAccumulator } from '../../../cli/src/orchestrator/run/run-accumulator.ts';
import {
	recordFeatureCommits,
	recordInferredRepoPaths,
	recordReportedPaths,
	runCloseEvidence,
} from '../../../cli/src/orchestrator/run/run-close-evidence.ts';
import { plan } from './orchestrator-fixture.ts';

export const featureId = 'feat-a';
/** A completion an agent dated in the future, as tonight's keep.md runs did. */
export const agentFutureStamp = '2099-01-01T00:00:00.000Z';

export async function git(cwd: string, args: string[]): Promise<string> {
	const proc = Bun.spawn(['git', '-C', cwd, ...args], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr || stdout}`);
	return stdout.trim();
}

/** A repository whose project sits at `nestedPath` inside it ('' for the root), with `.aidd/`
 * ignored the way every supported profile has it, and one base commit. */
export async function makeProject(
	root: string,
	nestedPath = '',
): Promise<{ projectDir: string; repoDir: string; store: FileAiddStore }> {
	const repoDir = join(root, 'repo');
	const projectDir = nestedPath === '' ? repoDir : join(repoDir, nestedPath);
	await mkdir(projectDir, { recursive: true });
	await git(repoDir, ['init', '-q', '-b', 'main']);
	await appendFile(
		join(repoDir, '.git', 'config'),
		'[user]\n\temail = test@aidd.local\n\tname = aidd test\n[commit]\n\tgpgsign = false\n',
	);
	await writeFile(join(repoDir, '.gitignore'), '.aidd/\n');
	await writeFile(join(projectDir, 'base.ts'), 'export const base = 1;\n');
	await git(repoDir, ['add', '-A']);
	await git(repoDir, ['commit', '-q', '-m', 'base']);
	const store = new FileAiddStore(projectDir);
	await store.writeFeature(agentCompleted());
	return { projectDir, repoDir, store };
}

/** The record as an agent leaves it after flipping it on disk: completed, future-dated, no list. */
export function agentCompleted(extra: Partial<Feature> = {}): Feature {
	return {
		completedAt: agentFutureStamp,
		dependencies: [],
		description: 'A feature the run completes.',
		id: featureId,
		passes: true,
		status: 'completed',
		title: 'Feature A',
		updatedAt: agentFutureStamp,
		...extra,
	};
}

/** Write each file under `checkoutDir` and commit them, returning the commit hash. */
export async function commitFiles(
	checkoutDir: string,
	files: Record<string, string>,
	message: string,
): Promise<string> {
	for (const [path, body] of Object.entries(files)) {
		await mkdir(dirname(join(checkoutDir, path)), { recursive: true });
		await writeFile(join(checkoutDir, path), body);
	}
	await git(checkoutDir, ['add', '-A']);
	await git(checkoutDir, ['commit', '-q', '-m', message]);
	return await git(checkoutDir, ['rev-parse', 'HEAD']);
}

/** An accumulator holding one accepted completion of `featureId` and its iteration's commits. */
export function acceptedRun(input: {
	hashes: string[];
	inferredRepoPaths?: string[];
	reportedPaths?: string[];
}): RunAccumulator {
	const acc = createRunAccumulator('run_close_test', Date.now());
	for (const hash of input.hashes) acc.commitsCreated.push({ hash, subject: 'run work' });
	recordFeatureCommits(acc, featureId, input.hashes);
	recordReportedPaths(acc, input.reportedPaths ?? []);
	recordInferredRepoPaths(acc, input.inferredRepoPaths ?? []);
	runCloseEvidence(acc).accepted.add(featureId);
	acc.completedFeatures.add(featureId);
	return acc;
}

export function inPlacePlan(projectDir: string): RunPlan {
	return plan(projectDir);
}
