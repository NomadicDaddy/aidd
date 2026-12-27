import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RecipeDefinition } from '../../backend/src/types.ts';

import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { makeStopHarness, waitFor } from './_helpers/pipeline-stop-harness.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// Session Stop kills the shell commands it finds in a registry the runner fills once a command has
// started. A Stop that landed while the runner was still preparing found nothing to kill, and the
// command then started and ran to its end (Morticia #102778).

allowProcessStops();

/** The runner's first wait after the last stop check, held open by the tests. */
const waits = ShellCommandRunner.prototype as unknown as {
	noProjectCwd: () => Promise<{ kind: 'other' }>;
};

let restore: (() => void) | undefined;
afterEach(() => {
	restore?.();
	restore = undefined;
});

/** Holds the runner's nth command before it starts, until the returned release is called. */
function holdCommand(nth: number): { release: () => void; reached: () => boolean } {
	const gate = Promise.withResolvers<void>();
	let entered = 0;
	const spy = spyOn(waits, 'noProjectCwd').mockImplementation(async () => {
		entered += 1;
		if (entered === nth) await gate.promise;
		return { kind: 'other' };
	});
	restore = () => spy.mockRestore();
	return { reached: () => entered >= nth, release: gate.resolve };
}

async function withHarness(
	body: (harness: Awaited<ReturnType<typeof makeStopHarness>>) => Promise<void>,
): Promise<void> {
	const workspace = await testTempDir('aidd-stop-before-spawn-');
	const harness = await makeStopHarness(workspace);
	try {
		await body(harness);
	} finally {
		harness.dispose();
		await removeTempTree(workspace);
	}
}

/** The files a contained launcher reports through (shellQuiescence.ts). */
function stepResultFiles(): string[] {
	return readdirSync(tmpdir()).filter((name) => name.startsWith('aidd-step-'));
}

const MARK = { command: 'echo ran > ran.txt' };
const QUIET = { command: 'echo fine' };

type ShellStep = Partial<RecipeDefinition['steps'][number]>;

function recipe(step: ShellStep): Omit<RecipeDefinition, 'parameters'> {
	return {
		id: 'stopped_early',
		name: 'Stopped early',
		steps: [{ configJson: QUIET, id: 'sh', name: 'Shell', stepType: 'shell', ...step }],
	};
}

describe('Session Stop before a command has started', () => {
	test.each<{ held: number; name: string; rows: Record<string, string>; step: ShellStep }>([
		{ held: 1, name: 'a shell step', rows: { step: 'stopped' }, step: { configJson: MARK } },
		{
			held: 1,
			name: 'a pre-hook',
			rows: { 'pre-hook': 'stopped', step: 'stopped' },
			step: { preHookJson: MARK },
		},
		{
			held: 2,
			name: 'a post-hook',
			// The step had finished before the Stop, so it keeps its own result.
			rows: { 'post-hook': 'stopped', step: 'completed' },
			step: { postHookJson: MARK },
		},
	])('$name never starts, and the session ends stopped', async ({ held, rows, step }) => {
		await withHarness(async ({ launch, pipelineService, projectDir, session, steps }) => {
			const command = holdCommand(held);
			const { id } = await launch(recipe(step));
			await waitFor(command.reached, 'the held command');
			const stopped = pipelineService.stopSession(id);
			await waitFor(async () => (await session(id))?.status === 'stopping', 'stopping');
			command.release();

			await stopped;
			await waitFor(async () => (await session(id))?.status === 'stopped', 'stopped');
			expect(existsSync(join(projectDir, 'ran.txt'))).toBe(false);
			const recorded = await steps(id);
			expect(Object.fromEntries(recorded.map((row) => [row.phase, row.status]))).toEqual(
				rows,
			);
		});
	});

	test('without a Stop the held command runs as before', async () => {
		await withHarness(async ({ launch, projectDir, session, steps }) => {
			const command = holdCommand(1);
			const { id } = await launch(recipe({ configJson: MARK }));
			await waitFor(command.reached, 'the held command');
			command.release();
			await waitFor(async () => (await session(id))?.status === 'completed', 'completed');
			expect(existsSync(join(projectDir, 'ran.txt'))).toBe(true);
			expect((await steps(id))[0]?.status).toBe('completed');
		});
	});
});

describe('a stop seen while the containment is prepared', () => {
	test('leaves the command unspawned and closes the containment', async () => {
		const workspace = await testTempDir('aidd-stop-containment-');
		try {
			let stopping = false;
			const calls: string[] = [];
			const active: ConstructorParameters<
				typeof ShellCommandRunner
			>[0]['activeShellProcesses'] = new Map();
			const runner = new ShellCommandRunner({
				activeShellProcesses: active,
				containment: () => ({
					attach: () => calls.push('attach'),
					prepare: async (argv) => {
						calls.push('prepare');
						stopping = true;
						return { argv };
					},
					settle: async () => {
						calls.push('settle');
						return { stopped: [] };
					},
				}),
				getAllowedRoots: () => [workspace],
				isStopping: () => stopping,
			});
			const result = await runner.run(MARK.command, workspace, 'session');
			expect(result).toEqual({ notStarted: true, ok: false });
			expect(calls).toEqual(['prepare', 'settle']);
			expect(active.size).toBe(0);
			expect(existsSync(join(workspace, 'ran.txt'))).toBe(false);
		} finally {
			await removeTempTree(workspace);
		}
	});

	test("this platform's own containment leaves nothing behind", async () => {
		const workspace = await testTempDir('aidd-stop-own-containment-');
		try {
			const before = stepResultFiles();
			const runner = new ShellCommandRunner({
				activeShellProcesses: new Map(),
				getAllowedRoots: () => [workspace],
				isStopping: () => true,
			});
			const startedAt = Date.now();
			expect(await runner.run(MARK.command, workspace, 'session')).toEqual({
				notStarted: true,
				ok: false,
			});
			// The job it made is empty, so closing it must not sit out the wait for a full one.
			expect(Date.now() - startedAt).toBeLessThan(4_000);
			expect(stepResultFiles()).toEqual(before);
		} finally {
			await removeTempTree(workspace);
		}
	});
});
