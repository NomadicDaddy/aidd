import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { EXT_LOG_PATH_ENV } from '../../../shared/src/metadata/active-runs/environment.ts';
import { testTempRoot } from '../../_helpers/temp.ts';

/**
 * The environment for a test that spawns the real CLI. The CLI resolves its data directory from the
 * install root, this checkout, so an unclaimed run creates `<checkout>/data/run-logs` for its log
 * (cli/src/app.ts). Claiming AIDD_EXT_LOG_PATH, as the benchmark harness does, puts that log under
 * testTempRoot instead, outside both the checkout and the fixture project
 * (test-suite-never-reads-the-user-config, found by the root guard on 2026-11-21).
 * @param label A short name for the spawning test, used in the log's file name.
 * @returns The inherited environment, with the run's log path claimed.
 */
export function cliRunEnv(label: string): NodeJS.ProcessEnv {
	const logPath = join(testTempRoot, 'cli-run-logs', `${label}-${randomUUID()}.log`);
	// Bun.spawn inherits the whole environment when `env` is omitted; this restates that
	// inheritance in order to add the one claimed log path.
	return { ...process.env, [EXT_LOG_PATH_ENV]: logPath }; // allow-env-spread-policy
}
