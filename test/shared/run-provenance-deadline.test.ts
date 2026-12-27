import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
	boundedCommand,
	boundedGitProbe,
	resolveAiddRunProvenance,
} from '../../shared/src/run-provenance-resolve.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { allowProcessStops } from '../_helpers/process-stops.ts';

allowProcessStops();

// The provenance probe runs git status, which runs the repository's own core.fsmonitor program,
// and the backend awaits it before admitting a run, so a monitor that never returns held the run
// forever (run-provenance clause 7). The fixture's monitor sleeps 3 s and then writes a marker.
// Under a 500 ms deadline the probe must answer quickly with the revision read and the dirty
// state unknown, and the monitor must be stopped with it, so the marker never appears. Git reads
// no operator configuration here:
// the global file is an empty one and the system file is off.

const MONITOR_SLEEP_S = 3;

interface Fixture {
	marker: string;
	repo: string;
}

async function git(args: string[], cwd: string): Promise<void> {
	const proc = Bun.spawn(['git', ...args], {
		cwd,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if ((await proc.exited) !== 0) {
		throw new Error(`git ${args.join(' ')}: ${await new Response(proc.stderr).text()}`);
	}
}

async function withSlowMonitor(run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const root = await testTempDir('aidd-provenance-deadline-');
	const saved = {
		global: process.env['GIT_CONFIG_GLOBAL'],
		system: process.env['GIT_CONFIG_NOSYSTEM'],
	};
	try {
		const globalConfig = join(root, 'empty.gitconfig');
		await writeFile(globalConfig, '', 'utf8');
		process.env['GIT_CONFIG_GLOBAL'] = globalConfig;
		process.env['GIT_CONFIG_NOSYSTEM'] = '1';
		const repo = join(root, 'repo');
		const marker = join(root, 'monitor-finished').replaceAll('\\', '/');
		const monitor = join(root, 'slow-monitor.sh').replaceAll('\\', '/');
		// Executable, or git on Linux can't run it and status answers without it; Git for Windows
		// runs it through sh whatever its mode. The marker needs a sleep that ended by itself: a stop
		// ends the sleep before its shell, which could still run a next line.
		await writeFile(
			monitor,
			`#!/bin/sh\nsleep ${String(MONITOR_SLEEP_S)} && echo done > "${marker}"\n`,
			{ encoding: 'utf8', mode: 0o755 },
		);
		await Bun.write(join(repo, 'a.txt'), 'a\n');
		await git(['init', '-q'], repo);
		await git(['add', 'a.txt'], repo);
		await git(
			['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'a'],
			repo,
		);
		await git(['config', 'core.fsmonitor', monitor], repo);
		// One start only. By default git runs a failed monitor again in the older format, and on Linux it can
		// do so between the monitor's stop and its own (a-stopped-script-runs-no-further-command).
		await git(['config', 'core.fsmonitorHookVersion', '2'], repo);
		await run({ marker, repo });
	} finally {
		for (const [key, value] of [
			['GIT_CONFIG_GLOBAL', saved.global],
			['GIT_CONFIG_NOSYSTEM', saved.system],
		] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await removeTempTree(root).catch(() => {});
	}
}

describe('the provenance probe has a deadline', () => {
	test('a monitor that runs past it is stopped, and the dirty state reads as unknown', async () => {
		await withSlowMonitor(async ({ marker, repo }) => {
			const started = Date.now();
			const provenance = await resolveAiddRunProvenance(repo, (args, cwd) =>
				boundedGitProbe(args, cwd, 500),
			);
			expect(Date.now() - started).toBeLessThan(MONITOR_SLEEP_S * 1000);
			expect(provenance.aiddRevision).toMatch(/^[0-9a-f]{40}$/);
			expect(provenance.aiddDirty).toBeNull();
			// Past the monitor's own sleep: had it survived the stop, the marker would be there.
			await Bun.sleep(MONITOR_SLEEP_S * 1000 + 1500 - (Date.now() - started));
			expect(existsSync(marker)).toBe(false);
		});
	}, 30_000);

	test('within the deadline the monitor runs to its end, so the fixture does exercise it', async () => {
		await withSlowMonitor(async ({ marker, repo }) => {
			const provenance = await resolveAiddRunProvenance(repo);
			expect(provenance.aiddRevision).toMatch(/^[0-9a-f]{40}$/);
			expect(existsSync(marker)).toBe(true);
		});
	}, 30_000);

	test('a process that keeps stdout open after the command exits does not hold the answer', async () => {
		// Roger #55676: the deadline covers the output too. The stand-in exits at once, leaving a
		// detached child that holds the inherited stdout open for 5 s (node:child_process passes the
		// handle on; Bun.spawn's inherit doesn't keep it); waiting on stdout after the exit, as the
		// probe first did, took those 5 s.
		const holdsStdout = [
			"const { spawn } = require('node:child_process');",
			"const child = spawn(process.execPath, ['-e', 'await Bun.sleep(5000)'],",
			"\t{ detached: true, stdio: ['ignore', 'inherit', 'ignore'] });",
			'child.unref();',
			"console.log('exited');",
		].join('\n');
		const started = Date.now();
		const result = await boundedCommand(
			[process.execPath, '-e', holdsStdout],
			process.cwd(),
			500,
		);
		expect(Date.now() - started).toBeLessThan(3000);
		expect(result).toEqual({ exitCode: 1, stdout: '' });
	}, 30_000);

	test('with no git on PATH the provenance is unknown, not a rejection', async () => {
		// Roger #55695: gitExecutable throws when no PATH entry holds git, and the probe has to
		// read that as a failed probe, as it did before the deadline work.
		const empty = await testTempDir('aidd-provenance-no-git-');
		const saved = { Path: process.env['Path'], PATH: process.env['PATH'] };
		try {
			process.env['PATH'] = empty;
			process.env['Path'] = empty;
			expect(await boundedGitProbe(['rev-parse', 'HEAD'], process.cwd())).toEqual({
				exitCode: 1,
				stdout: '',
			});
			const provenance = await resolveAiddRunProvenance(process.cwd());
			expect(provenance.aiddRevision).toBeNull();
			expect(provenance.aiddDirty).toBeNull();
		} finally {
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			await removeTempTree(empty).catch(() => {});
		}
	});
});
