import { EXT_RUN_ID_ENV } from 'aidd-shared/metadata/active-runs';
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeLauncherRoot, makeProject, makeService } from './_helpers/admission-harness.ts';
import { withHeldRuns } from './_helpers/held-runs.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { allowLoadedMachine, STATE_WAIT_BACKSTOP_MS } from './_helpers/wait-for-state.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

allowLoadedMachine();

async function rejection(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (error) {
		return String(error);
	}
	return 'no error';
}

// The run can't record itself until the gate file exists, however fast the machine is.
function gated(held: string, workspace: string): string {
	return `
{
	const { existsSync } = await import('node:fs');
	const { workspace, gate } = ${JSON.stringify({ gate: gateFile(workspace), workspace })};
	while (existsSync(workspace) && !existsSync(gate)) await Bun.sleep(25);
}
${held}`;
}

function gateFile(workspace: string): string {
	return join(workspace, 'gate');
}

describe('held runs', () => {
	test('release waits for a launched run that has not recorded itself yet', async () => {
		let tree = '';
		await withHeldRuns(
			{ prefix: 'aidd-held-late-', script: gated },
			async ({ held, rootDir, workspace }) => {
				tree = workspace;
				const projectDir = await makeProject(workspace);
				const { service, sqlite } = makeService({
					allowedRoot: workspace,
					dataDir: join(workspace, 'data'),
					rootDir,
				});
				try {
					const run = await service.launchRun(
						{ projectDir },
						{ initiator: 'operator', launcher: TEST_LAUNCHER },
					);
					expect(await rejection(held.release(500))).toContain(
						`${run.id} not started yet`,
					);
					await writeFile(gateFile(workspace), '');
					await held.release();
					expect(await held.spawnedIds()).toEqual([run.id]);
				} finally {
					await writeFile(gateFile(workspace), '');
					service.markDisposed();
					sqlite.close();
				}
			},
		);
		expect(existsSync(tree)).toBe(false);
	});

	test('a run that starts after its tree is gone ends without bringing it back', async () => {
		let script = '';
		let tree = '';
		await withHeldRuns({ prefix: 'aidd-held-gone-' }, async ({ held, workspace }) => {
			script = held.script;
			tree = workspace;
		});
		expect(existsSync(tree)).toBe(false);
		const rootDir = await makeLauncherRoot(script);
		try {
			const late = Bun.spawnSync(
				[process.execPath, join(rootDir, 'cli', 'src', 'index.ts')],
				{
					env: { ...process.env, [EXT_RUN_ID_ENV]: 'run_late' },
					timeout: STATE_WAIT_BACKSTOP_MS,
				},
			);
			expect(late.exitCode).toBe(0);
			expect(existsSync(tree)).toBe(false);
		} finally {
			await removeTempTree(rootDir);
		}
	});

	test('Bun.spawn is put back when setup fails and when teardown fails', async () => {
		const original = Bun.spawn;
		let replaced = false;
		const setup = withHeldRuns(
			{
				prefix: 'aidd-held-setup-',
				script: () => {
					replaced = Bun.spawn !== original;
					throw new Error('setup failed');
				},
			},
			async () => undefined,
		);
		expect(await rejection(setup)).toContain('setup failed');
		expect(replaced).toBe(true);
		expect(Bun.spawn).toBe(original);

		// With the workspace gone, the release file can't be written.
		let rootLeft = '';
		const teardown = withHeldRuns(
			{ prefix: 'aidd-held-teardown-' },
			async ({ rootDir, workspace }) => {
				rootLeft = rootDir;
				await removeTempTree(workspace);
			},
		);
		expect(await rejection(teardown)).toContain('ENOENT');
		expect(Bun.spawn).toBe(original);
		await removeTempTree(rootLeft);
	});
});
