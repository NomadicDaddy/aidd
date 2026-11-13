#!/usr/bin/env bun
/**
 * Runs one command inside a process-tree container, set up before the command starts.
 *
 * Usage: containedLauncher.ts (--job <name> | --subreaper) --result <file> -- <command...>
 *
 * Containing a shell from outside left a window: the shell is started, then assigned, and anything
 * it created in between was outside (Roger, 08c19325). This launcher sets the containment on itself
 * first, so every process the command creates is inside from the start.
 * - `--job <name>` (Windows): join the job the parent created; the parent ends what remains in it.
 * - `--subreaper` (Linux): become the child subreaper of the subtree, so every orphan comes back
 *   here; once the command exits, end the remaining children until none is left.
 *
 * The outcome is written to the result file as JSON, never inferred from the exit code, which is
 * the command's own: `{ exitCode, quiet, setupError?, stopped }`. A launcher that could not set up
 * containment runs nothing.
 */
import { writeFileSync } from 'node:fs';
import { exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { becomeSubreaper, endChildren } from './subreaper.ts';
import { assignSelfToJob } from './windowsJob.ts';

/** This script's path, for the parent to spawn. */
export const CONTAINED_LAUNCHER = fileURLToPath(import.meta.url);

export interface LaunchResult {
	exitCode: null | number;
	/** False when children were still running after they were ended. */
	quiet: boolean;
	setupError?: string;
	stopped: number[];
}

/** How long the tree gets to finish on its own, then how long ended children get to go. */
const GRACE_MS = 500;
const END_TIMEOUT_MS = 5_000;

function option(args: string[], name: string): string | undefined {
	const at = args.indexOf(name);
	return at === -1 ? undefined : args[at + 1];
}

async function setUp(args: string[]): Promise<null | string> {
	const job = option(args, '--job');
	if (job !== undefined) return await assignSelfToJob(job);
	if (args.includes('--subreaper')) return await becomeSubreaper();
	return 'no containment was requested';
}

async function main(argv: string[]): Promise<number> {
	const split = argv.indexOf('--');
	const args = split === -1 ? argv : argv.slice(0, split);
	const command = split === -1 ? [] : argv.slice(split + 1);
	const resultPath = option(args, '--result');
	if (resultPath === undefined || command.length === 0) {
		process.stderr.write('aidd contained launcher: --result and a command are required\n');
		return 2;
	}
	const report = (result: LaunchResult) => writeFileSync(resultPath, JSON.stringify(result));
	const setupError = await setUp(args);
	if (setupError !== null) {
		report({ exitCode: null, quiet: false, setupError, stopped: [] });
		process.stderr.write(`aidd: ${setupError}\n`);
		return 1;
	}
	const child = Bun.spawn(command, {
		stdio: ['ignore', 'inherit', 'inherit'],
		windowsHide: true,
	});
	const exitCode = await child.exited;
	const ended = args.includes('--subreaper')
		? await endChildren(GRACE_MS, END_TIMEOUT_MS)
		: { quiet: true, stopped: [] };
	report({ exitCode, quiet: ended.quiet, stopped: ended.stopped });
	return exitCode;
}

if (import.meta.main) exit(await main(process.argv.slice(2)));
