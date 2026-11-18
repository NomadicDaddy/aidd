import { join, resolve } from 'node:path';
import { chdir, cwd } from 'node:process';

import { parseSharedCoreArgs } from '../../scripts/smokestack/lib/shared-core/sync-args.ts';
import { runSharedCoreSync } from '../../scripts/smokestack/sync-shared-core.ts';

/** Where the delivered sync and its manifest live in this repository. */
const MANIFEST_DIR = join(import.meta.dir, '..', '..', 'scripts', 'smokestack');

/**
 * Runs the delivered sync's entry point in process, from `root`, as
 * `bun scripts/smokestack/sync-shared-core.ts <args>` would there, and returns its exit code with
 * everything it printed. In process, because a spawned copy would not be measured; the cost is that this
 * exercises the exported parser and runner and not the command line or the package script.
 */
export function runSharedCoreFrom(root: string, ...args: string[]): { code: number; out: string } {
	const lines: string[] = [];
	const original = {
		error: console.error,
		info: console.info,
		log: console.log,
		warn: console.warn,
	};
	const collect = (...parts: unknown[]): void => {
		lines.push(parts.map(String).join(' '));
	};
	const before = cwd();
	// The delivered sync reports its result through console.info since smokestack v0.5.1.
	console.info = collect;
	console.log = collect;
	console.warn = collect;
	console.error = collect;
	chdir(root);
	try {
		// Since smokestack 0.10, the sync's default place is the directory it was loaded from, fixed
		// when the module loads, so an in-process run from `root` names it.
		const place = { manifestDir: MANIFEST_DIR, root: resolve(root) };
		return { code: runSharedCoreSync(parseSharedCoreArgs(args), place), out: lines.join('\n') };
	} finally {
		chdir(before);
		console.info = original.info;
		console.log = original.log;
		console.warn = original.warn;
		console.error = original.error;
	}
}
