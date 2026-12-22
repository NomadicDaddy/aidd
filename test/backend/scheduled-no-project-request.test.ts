import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { scheduledNoProjectPath } from '../../backend/src/services/scheduled/noProjectDir.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { insertScheduledExecution } from './_helpers/scheduled-execution.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { createTestServer } from './_helpers/web-test-server.ts';

// scheduled-tasks, final block #20: only the scheduler sets the
// execution id that sends a launch to the no-project directory. A request that replays a genuine
// scope-none id, and names that directory, gets no exception from either launch route.

const SKILL = `---
name: fleet-sweep
description: 'Sweep the fleet.'
metadata:
    aidd-category: runtime
---

# Fleet sweep
`;

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

describe('a launch request cannot claim a scheduled occurrence', () => {
	test('a directive or skill body carrying a real scope-none execution id is refused', async () => {
		const temp = await testTempDir('aidd-no-project-request-');
		const fleet = join(temp, 'fleet');
		await mkdir(join(fleet, 'app', '.aidd'), { recursive: true });
		const dataDir = join(temp, 'aidd-data');
		const rootDir = join(temp, 'aidd-root');
		await mkdir(join(rootDir, 'skills', 'fleet-sweep'), { recursive: true });
		await Bun.write(join(rootDir, 'skills', 'fleet-sweep', 'SKILL.md'), SKILL);
		const server = await createTestServer(rootDir, temp, { allowedRoots: [fleet], dataDir });
		try {
			const sqlite = server.database.sqlite;
			if (sqlite === undefined) throw new Error('The test server has no in-process database');
			const executionId = insertScheduledExecution(sqlite, 'none');
			const own = scheduledNoProjectPath(dataDir);
			await mkdir(own, { recursive: true });
			const post = (path: string, body: Record<string, string>) =>
				server.app.handle(
					new Request(`http://localhost/api/v1${path}`, {
						body: JSON.stringify({
							...body,
							launcher: 'test',
							scheduledTaskExecutionId: executionId,
						}),
						headers: { 'content-type': 'application/json' },
						method: 'POST',
					}),
				);

			const directive = await post('/runs/directive', {
				executionIntent: 'review-only',
				projectDir: own,
				prompt: 'Summarize the fleet.',
			});
			const skill = await post('/skills/fleet-sweep/run', {
				executionIntent: 'review-only',
				projectDir: own,
			});

			for (const response of [directive, skill]) {
				expect(response.status).toBe(400);
				expect(await response.text()).toContain('outside allowed roots');
			}
			const count = (table: string) =>
				sqlite.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n;
			expect(count('runs')).toBe(0);
			expect(count('pipeline_sessions')).toBe(0);
			expect(await exists(join(own, '.aidd'))).toBe(false);
		} finally {
			server.runService.markDisposed();
			await server.database.close();
			await removeTempTree(temp);
		}
	});
});
