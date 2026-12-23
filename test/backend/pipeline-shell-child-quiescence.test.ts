import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ShellCommandRunner } from '../../backend/src/services/pipeline/shellCommandRunner.ts';
import { stepContainment } from '../../backend/src/services/pipeline/shellQuiescence.ts';
import { CONTAINED_LAUNCHER } from '../../shared/src/lib/containedLauncher.ts';
import { isProcessAlive } from '../../shared/src/lib/processTree.ts';
import { allowProcessStops, stopReported } from '../_helpers/process-stops.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { refuseSignals, spawnSleeper } from './_helpers/run-process-fixture.ts';

// A shell step was done when the shell exited, so a detached child it started kept writing after
// the metadata-only step had passed its write-boundary check (cli-write-allowlist-guard
// clause 9). Each case uses a disposable folder, and any fixture child still running at the
// end is stopped before the folder is removed.

const SESSION = 'quiescence';
const bunPath = process.execPath.replaceAll('\\', '/');

type Containment = NonNullable<ConstructorParameters<typeof ShellCommandRunner>[0]['containment']>;

function runner(dir: string, containment?: Containment) {
	return new ShellCommandRunner({
		activeShellProcesses: new Map(),
		...(containment === undefined ? {} : { containment }),
		getAllowedRoots: () => [dir],
	});
}

async function withFolder(run: (dir: string) => Promise<void>): Promise<void> {
	const dir = await testTempDir('aidd-shell-quiescence-');
	try {
		await run(dir);
	} finally {
		await removeTempTree(dir);
	}
}

allowProcessStops();

describe('a shell step ends only when nothing it started is running', () => {
	test('an ordinary command still completes', async () => {
		await withFolder(async (dir) => {
			const result = await runner(dir).run('echo foreground-done', dir, SESSION);
			expect(result.ok).toBe(true);
			expect(result.outputSummary).toContain('foreground-done');
		});
	});

	test('a detached child that writes after a delay is stopped before it can write', async () => {
		await withFolder(async (dir) => {
			const late = join(dir, 'late.txt').replaceAll('\\', '/');
			const script = join(dir, 'spawn.ts');
			writeFileSync(
				script,
				[
					`const child = Bun.spawn([${JSON.stringify(bunPath)}, '-e', ${JSON.stringify(
						`await Bun.sleep(1500); await Bun.write(${JSON.stringify(late)}, 'late');`,
					)}], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });`,
					'child.unref();',
					"console.log('spawned', child.pid);",
				].join('\n'),
			);
			const result = await runner(dir).run(`"${bunPath}" spawn.ts`, dir, SESSION);
			const pid = Number(/spawned (\d+)/.exec(result.outputSummary ?? '')?.[1]);
			const reportedAt = Date.now();
			try {
				expect(result.ok).toBe(true);
				expect(result.outputSummary).toContain('aidd stopped');
				await Bun.sleep(2_500);
				expect(existsSync(late)).toBe(false);
			} finally {
				if (Number.isInteger(pid) && isProcessAlive(pid))
					await stopReported(pid, reportedAt);
			}
		});
	});

	test('a tree that cannot be checked fails the step instead of completing it', async () => {
		await withFolder(async (dir) => {
			const result = await runner(dir, () => ({
				attach: () => {},
				prepare: async (command) => ({ argv: command }),
				settle: async () => ({ error: 'could not read the process table' }),
			})).run('echo looks-fine', dir, SESSION);
			expect(result.ok).toBe(false);
			expect(result.errorMessage).toContain('could not be confirmed finished');
		});
	});

	// Containment is set before the command starts, or the command doesn't start (Roger,
	// 08c19325): a metadata-only step on a platform without it is refused, not run on sampling.
	test('a step whose containment cannot be set up is not run', async () => {
		await withFolder(async (dir) => {
			const marker = join(dir, 'ran.txt');
			let required: boolean | undefined;
			const result = await runner(dir, (requireContainment) => {
				required = requireContainment;
				return {
					attach: () => {},
					prepare: async () => ({ error: 'no containment here' }),
					settle: async () => ({ stopped: [] }),
				};
			}).run(`echo ran > '${marker.replaceAll('\\', '/')}'`, dir, SESSION, {
				metadataOnly: true,
			});
			expect(required).toBe(true);
			expect(result.ok).toBe(false);
			expect(result.errorMessage).toContain('was not run: no containment here');
			expect(existsSync(marker)).toBe(false);
		});
	});
});

describe('containment is chosen per platform and set up before the command', () => {
	test('a metadata-only step is refused where no containment exists, and others sample', async () => {
		const refused = await stepContainment(true, 'darwin').prepare(['bash', '-lc', 'true']);
		expect(refused).toEqual({
			error: "a metadata-only shell step can't be contained on darwin, so it is not run",
		});
		expect(await stepContainment(false, 'darwin').prepare(['bash'])).toEqual({
			argv: ['bash'],
		});
	});

	test('a sampled step reports a process that refuses the signal', async () => {
		const sleeper = spawnSleeper();
		const refused = refuseSignals(sleeper.pid);
		try {
			const containment = stepContainment(false, 'darwin');
			containment.attach(sleeper.pid);
			expect(await containment.settle()).toEqual({
				error: `processes survived cleanup: ${sleeper.pid}`,
			});
		} finally {
			refused.restore();
			sleeper.kill();
		}
	});

	// Windows only: elsewhere kernel32 can't load, which would pass this for the wrong reason.
	test.if(process.platform === 'win32')(
		'a launcher that cannot join its job runs nothing and reports why',
		async () => {
			await withFolder(async (dir) => {
				const marker = join(dir, 'ran.txt');
				const result = join(dir, 'result.json');
				const launcher = Bun.spawn(
					[
						process.execPath,
						CONTAINED_LAUNCHER,
						'--result',
						result,
						'--job',
						`aidd-step-missing-${crypto.randomUUID()}`,
						'--',
						process.execPath,
						'-e',
						`await Bun.write(${JSON.stringify(marker)}, 'ran')`,
					],
					{ stderr: 'pipe', stdout: 'pipe' },
				);
				expect(await launcher.exited).toBe(1);
				expect(existsSync(marker)).toBe(false);
				const report = JSON.parse(readFileSync(result, 'utf8')) as { setupError?: string };
				expect(report.setupError).toBeDefined();
			});
		},
	);
});
