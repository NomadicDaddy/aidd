import type { WorktreePlan } from 'aidd-shared/plan/types';

import { FileAiddStore } from 'aidd-shared/metadata/store';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createRunWorktree } from '../../../cli/src/orchestrator/run/worktree-manager.ts';
import { seedWorktreeMetadata } from '../../../cli/src/orchestrator/run/worktree-metadata-session.ts';
import { testTempDir } from '../../_helpers/temp.ts';
import { agentCompleted, featureId, makeProject } from './run-close-fixture.ts';

/** Every root a run was made in, for the test file's cleanup. */
export const discardedRunRoots: string[] = [];

export const featurePath = `features/${featureId}/feature.json`;

/** A canonical project with three metadata files, its run worktree seeded from them, and the
 * run's edits: the record completed, a new changelog, one doc deleted, and volatile state. */
export async function discardedRun(name: string, edits = true) {
	const root = await testTempDir(`metadata-keep-${name}`);
	discardedRunRoots.push(root);
	const canonical = await makeProject(root);
	await writeFile(join(canonical.projectDir, '.aidd', 'screen-map.md'), 'screens\n');
	await writeFile(join(canonical.projectDir, '.aidd', 'old-notes.md'), 'old\n');
	const worktree = (await createRunWorktree(canonical.projectDir, 'run1', {
		baseDir: join(root, 'wt'),
	})) as WorktreePlan;
	const session = await seedWorktreeMetadata(canonical.projectDir, worktree.dir);
	const runAidd = join(worktree.dir, '.aidd');
	if (edits) {
		await new FileAiddStore(worktree.dir).writeFeature(agentCompleted({ summary: 'run edit' }));
		await writeFile(join(runAidd, 'CHANGELOG.md'), '## run entry\n');
		await rm(join(runAidd, 'old-notes.md'));
	}
	// Volatile per-run state, which is never part of the copy.
	await writeFile(join(runAidd, 'runs.jsonl'), '{}\n');
	await writeFile(join(runAidd, 'findings-ledger.jsonl'), '{}\n');
	await writeFile(join(runAidd, '.stop'), '');
	await mkdir(join(runAidd, 'active-runs'), { recursive: true });
	await writeFile(join(runAidd, 'active-runs', 'run1.json'), '{}\n');
	return { canonical, session, worktree };
}

/** sha256 of every canonical `.aidd` file but run evidence, which finalization always writes. */
export async function canonicalStore(projectDir: string): Promise<Record<string, string>> {
	const root = join(projectDir, '.aidd');
	const out: Record<string, string> = {};
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const rel = join(entry.parentPath, entry.name)
			.slice(root.length + 1)
			.replaceAll('\\', '/');
		if (rel.startsWith('iterations/') || rel.startsWith('reports/evidence/runs/')) continue;
		out[rel] = createHash('sha256')
			.update(await readFile(join(root, rel)))
			.digest('hex');
	}
	return out;
}
