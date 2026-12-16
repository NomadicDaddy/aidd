import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';

import type { QueriesContext } from '../../backend/src/services/run/queryContracts.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import * as schema from '../../backend/src/db/schema.ts';
import { reconcileStaleRuns } from '../../backend/src/services/run/activeRunReconcile.ts';
import { KEPT_UNMERGED } from '../../backend/src/services/run/worktreeReapChecks.ts';
import { BRANCH, deadRun, git } from './_helpers/dead-run-worktree.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// When the orphan reaper keeps a dead run's worktree (audit-git-destructive-safety-1792505776),
// the failed run's saved error says where it is, on which branch and why, and the live broadcast
// carries the same text.

/** A pid that is certainly not running: a child that has already exited. */
function exitedPid(): number {
	const child = Bun.spawnSync([process.execPath, '-e', 'console.log(process.pid)'], {
		stdout: 'pipe',
		windowsHide: true,
	});
	return Number(new TextDecoder().decode(child.stdout).trim());
}

test('boot reconciliation records and broadcasts the kept worktree, its branch and the reason', async () => {
	const { project, root, worktree } = await deadRun();
	const sqlite = new Database(':memory:');
	try {
		git(worktree, 'commit', '-q', '--allow-empty', '-m', 'unmerged');
		migrateWebDatabase(sqlite);
		const { commands, db } = wrapWebDatabase(sqlite);
		await db.insert(schema.runs).values({
			backend: 'codex',
			id: 'dead1',
			mode: 'coding',
			pid: exitedPid(),
			projectName: 'test',
			projectPath: project,
			source: 'web',
			startedAt: Date.now() - 10 * 60_000,
			status: 'running',
			worktreeBranch: BRANCH,
			worktreePath: worktree,
		});
		const broadcasts: { payload: { error?: string } }[] = [];
		const hub = {
			broadcast: (event: { payload: { error?: string } }) => broadcasts.push(event),
		};
		await reconcileStaleRuns({ commands, db, hub } as unknown as QueriesContext);
		const row = sqlite
			.query('SELECT status, error_message AS error FROM runs WHERE id = ?')
			.get('dead1') as { error: string; status: string };
		expect(row.status).toBe('failed');
		expect(row.error).toContain(`Kept its worktree at ${worktree} on branch ${BRANCH}`);
		expect(row.error).toContain(KEPT_UNMERGED);
		expect(broadcasts.map((b) => b.payload.error)).toEqual([row.error]);
		expect(existsSync(worktree)).toBe(true);
	} finally {
		sqlite.close();
		await removeTempTree(root);
	}
}, 30_000);
