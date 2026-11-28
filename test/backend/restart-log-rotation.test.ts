import { describe, expect, test } from 'bun:test';
import { BACKEND_LOG_ARCHIVE_MAX_AGE_MS } from 'aidd-shared/retention';
import { closeSync, existsSync, openSync, utimesSync, writeSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
	LIVE_ROTATED_LOG_FILES,
	rotateLiveBackendLogs,
} from '../../backend/src/services/backendLogRotation.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// audit-secret-handling-retention-1793522799-restart-supervisor-logs-append-with-no-rotation-or-
// age-bound: the restart supervisor's logs are bounded by the backend's live rotation, the one
// path that is safe while the supervisor may still hold them open (Roger #70952, Morticia #70951).
const restartLogs = ['backend-restart.log', 'backend-restart.error.log'];

describe('restart supervisor log rotation', () => {
	test('the live check copies and truncates both restart logs while append handles stay open', async () => {
		const dir = await testTempDir('aidd-restart-log-rotation-');
		try {
			for (const name of LIVE_ROTATED_LOG_FILES) await writeFile(join(dir, name), '12345678');
			// An archive past the 30-day window is pruned by the same check.
			const expired = join(dir, 'backend-restart.log.3');
			await writeFile(expired, 'old');
			const old = (Date.now() - BACKEND_LOG_ARCHIVE_MAX_AGE_MS - 60_000) / 1000;
			utimesSync(expired, old, old);
			// Opened as startHelpers.ts opens them for the supervisor, so the share mode is the same.
			const handles = restartLogs.map((name) => openSync(join(dir, name), 'a'));
			try {
				expect(await rotateLiveBackendLogs(dir, 8)).toEqual([true, true, true, true]);
				for (const fd of handles) writeSync(fd, 'next');
			} finally {
				for (const fd of handles) closeSync(fd);
			}
			for (const name of restartLogs) {
				expect(await readFile(join(dir, `${name}.1`), 'utf8')).toBe('12345678');
				expect(await readFile(join(dir, name), 'utf8')).toBe('next');
			}
			// Without the prune, the shift would only have renamed .3 to .4 (Roger #70966).
			expect(existsSync(expired)).toBe(false);
			expect(existsSync(join(dir, 'backend-restart.log.4'))).toBe(false);
		} finally {
			await removeTempTree(dir);
		}
	});

	test('the live check prunes an expired restart-log archive even when nothing rotates', async () => {
		const dir = await testTempDir('aidd-restart-log-prune-');
		try {
			await writeFile(join(dir, 'backend-restart.error.log'), 'small');
			const expired = join(dir, 'backend-restart.error.log.1');
			await writeFile(expired, 'old');
			const old = (Date.now() - BACKEND_LOG_ARCHIVE_MAX_AGE_MS - 60_000) / 1000;
			utimesSync(expired, old, old);
			expect(await rotateLiveBackendLogs(dir, 64)).toEqual([false, false, false, false]);
			expect(existsSync(expired)).toBe(false);
			expect(await readFile(join(dir, 'backend-restart.error.log'), 'utf8')).toBe('small');
		} finally {
			await removeTempTree(dir);
		}
	});

	test('every log the restart supervisor opens is in the live rotation list', async () => {
		const source = await readFile(
			resolve(import.meta.dir, '../../backend/src/startHelpers.ts'),
			'utf8',
		);
		const opened = [...source.matchAll(/openRestartLogFd\(rootDir, '([^']+)'\)/g)].map(
			(match) => match[1] ?? '',
		);
		expect(opened).toEqual(restartLogs);
		const live: readonly string[] = LIVE_ROTATED_LOG_FILES;
		for (const name of opened) expect(live).toContain(name);
	});
});
