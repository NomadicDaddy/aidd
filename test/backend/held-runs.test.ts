import { EXT_RUN_ID_ENV } from 'aidd-shared/metadata/active-runs';
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeLauncherRoot, makeProject, makeService } from './_helpers/admission-harness.ts';
import { holdRuns } from './_helpers/held-runs.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { allowLoadedMachine, STATE_WAIT_BACKSTOP_MS } from './_helpers/wait-for-state.ts';
import { testTempDir } from '../_helpers/temp.ts';

allowLoadedMachine();

describe('held runs', () => {
	test('release waits for a launched run that has not recorded itself yet', async () => {
		const workspace = await testTempDir('aidd-held-late-');
		const held = holdRuns(join(workspace, 'spawn-witness'));
		// The run can't record itself until this file exists, however fast the machine is.
		const gate = join(workspace, 'gate');
		const rootDir = await makeLauncherRoot(`
{
	const { existsSync } = await import('node:fs');
	const { workspace, gate } = ${JSON.stringify({ gate, workspace })};
	while (existsSync(workspace) && !existsSync(gate)) await Bun.sleep(25);
}
${held.script}`);
		try {
			const projectDir = await makeProject(workspace);
			const { service, sqlite } = makeService({
				allowedRoot: workspace,
				dataDir: join(workspace, 'data'),
				rootDir,
			});
			try {
				const run = await service.launchRun({ projectDir }, { initiator: 'operator' });
				let refused: unknown;
				try {
					await held.release(500);
				} catch (error) {
					refused = error;
				}
				expect(String(refused)).toContain(`${run.id} not started yet`);

				await writeFile(gate, '');
				await held.release();
				expect(await held.spawnedIds()).toEqual([run.id]);
			} finally {
				service.markDisposed();
				sqlite.close();
			}
		} finally {
			await writeFile(gate, '');
			await held.release();
			await removeTempTree(workspace);
			await removeTempTree(rootDir);
		}
		expect(existsSync(workspace)).toBe(false);
	});

	test('a run that starts after its tree is gone ends without bringing it back', async () => {
		const workspace = await testTempDir('aidd-held-gone-');
		const held = holdRuns(join(workspace, 'spawn-witness'));
		const rootDir = await makeLauncherRoot(held.script);
		try {
			await held.release();
			await removeTempTree(workspace);
			const late = Bun.spawnSync(
				[process.execPath, join(rootDir, 'cli', 'src', 'index.ts')],
				{
					env: { ...process.env, [EXT_RUN_ID_ENV]: 'run_late' },
					timeout: STATE_WAIT_BACKSTOP_MS,
				},
			);
			expect(late.exitCode).toBe(0);
			expect(existsSync(workspace)).toBe(false);
		} finally {
			await removeTempTree(workspace);
			await removeTempTree(rootDir);
		}
	});
});
