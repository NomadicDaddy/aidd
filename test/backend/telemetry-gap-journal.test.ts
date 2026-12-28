import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { DbCommands } from '../../backend/src/db/commands.ts';

import { TELEMETRY_SESSION_OPEN_KEY } from '../../backend/src/db/commands/telemetryCoverage.ts';
import { TelemetryCoverage } from '../../backend/src/services/telemetry/coverage.ts';
import { GapJournal } from '../../backend/src/services/telemetry/gapJournal.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import {
	coveredSince,
	database,
	noJournal,
	retiresWhen,
	setting,
} from './_helpers/telemetry-coverage-fixture.ts';

// The gap journal holds what the database can't: a gap whose marker write failed, and every
// recording's intent from just before the seal's delete. These pin it through the next boot,
// which claims it by renaming, applies it, and only then deletes what it claimed.

const quiet = { listenerStopped: true, timeoutMs: 1_000 };

let dir = '';
let path = '';
beforeEach(async () => {
	dir = await testTempDir('aidd-gap-journal-');
	path = join(dir, 'telemetry-gaps.journal');
});
afterEach(async () => {
	await removeTempTree(dir);
});

/** Commands that fail once the database is closed, as they do after `database.close`. */
function closable(commands: DbCommands): { close: () => void; commands: DbCommands } {
	let closed = false;
	const guard =
		<A, R>(run: (args: A) => Promise<R>) =>
		async (args: A) => {
			if (closed) throw new Error('database is closed');
			return run(args);
		};
	return {
		close: () => {
			closed = true;
		},
		commands: {
			...commands,
			advanceTelemetryCoverage: guard(commands.advanceTelemetryCoverage),
			closeTelemetrySession: guard(commands.closeTelemetrySession),
		},
	};
}

function journalFiles(): string[] {
	return readdirSync(dir).filter((name) => name.startsWith('telemetry-gaps.journal'));
}

async function boot(commands: DbCommands, now: number): Promise<TelemetryCoverage> {
	const coverage = new TelemetryCoverage(commands, new GapJournal(path), () => now);
	await coverage.recoverAtBoot();
	return coverage;
}

describe('gap journal after the seal', () => {
	test('a recording that fails after database.close is applied by the next boot', async () => {
		const { commands, sqlite } = database();
		const db = closable(commands);
		const coverage = await boot(db.commands, 1_000);
		await coverage.sealAtShutdown(quiet);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBeNull();
		db.close();
		// A pipeline step that outlived the seal: its row and its marker both fail.
		await coverage.track(40_000, () => coverage.noteGap(40_000));
		expect(coveredSince(sqlite)).toBe(1_000);
		expect(readFileSync(path, 'utf8')).toBe('40001\n40001\n');

		await boot(commands, 50_000);
		expect(coveredSince(sqlite)).toBe(40_001);
		expect(retiresWhen({ coveredSince: 40_001, windowStart: 30_000 })).toBe(false);
		expect(journalFiles()).toEqual([]);
	});

	test('an intent is journaled for a recording that starts while the delete is outstanding', async () => {
		const { commands, sqlite } = database();
		let deleting: () => void = () => undefined;
		const submitted = new Promise<void>((resolve) => {
			deleting = resolve;
		});
		const held = Promise.withResolvers<void>();
		const coverage = await boot(
			{
				...commands,
				closeTelemetrySession: async (args) => {
					deleting();
					await held.promise;
					return commands.closeTelemetrySession(args);
				},
			},
			1_000,
		);
		const sealed = coverage.sealAtShutdown(quiet);
		await submitted;
		let started = false;
		const recording = coverage.track(7_000, async () => {
			started = true;
			// The intent is on disk before the recording's own work begins.
			expect(readFileSync(path, 'utf8')).toBe('7001\n');
		});
		expect(started).toBe(true);
		held.resolve();
		await Promise.all([recording, sealed]);
		expect(setting(sqlite, TELEMETRY_SESSION_OPEN_KEY)).toBeNull();
		// A recording that succeeds costs only an unneeded advance at the next boot.
		await boot(commands, 9_000);
		expect(coveredSince(sqlite)).toBe(7_001);
	});

	test('with the journal unwritable too, the late gap is the logged residual', async () => {
		const { commands, sqlite } = database();
		const db = closable(commands);
		const coverage = new TelemetryCoverage(db.commands, noJournal(), () => 1_000);
		await coverage.recoverAtBoot();
		await coverage.sealAtShutdown(quiet);
		db.close();
		await coverage.track(40_000, () => coverage.noteGap(40_000));
		// Both stores failed: the next boot has nothing to apply and trusts the boundary.
		expect(await commands.recoverTelemetryCoverage({ now: 50_000 })).toBe(1_000);
		expect(coveredSince(sqlite)).toBe(1_000);
	});
});

describe('gap journal at boot', () => {
	test('claims made in the same millisecond keep both gaps, beside one named the old way', () => {
		const clock = spyOn(Date, 'now').mockReturnValue(1_000);
		try {
			const journal = new GapJournal(path);
			writeFileSync(`${path}.recovering-999-${process.pid}`, '5000\n');
			journal.append(6_000);
			expect(journal.claim().read.latest).toBe(6_000);
			journal.append(4_000);
			const { files, read } = journal.claim();
			expect(read).toEqual({ corrupt: false, latest: 6_000 });
			expect(files.map((file) => readFileSync(file, 'utf8')).sort()).toEqual([
				'4000\n',
				'5000\n',
				'6000\n',
			]);
		} finally {
			clock.mockRestore();
		}
	});

	test('a journal that will not parse, or ends in a torn write, moves the boundary to boot time', async () => {
		for (const text of ['5000\nnot-a-gap\n', '5000\n12']) {
			const { commands, sqlite } = database();
			await commands.recoverTelemetryCoverage({ now: 1_000 });
			await commands.closeTelemetrySession({});
			writeFileSync(path, text);
			await boot(commands, 9_000);
			expect(coveredSince(sqlite)).toBe(9_000);
			expect(journalFiles()).toEqual([]);
		}
	});

	test('a failed recovery keeps its claim, and the next boot applies it with a later append', async () => {
		const { commands, sqlite } = database();
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		await commands.closeTelemetrySession({});
		appendFileSync(path, '6000\n');
		const failing = await boot(
			{
				...commands,
				recoverTelemetryCoverage: async () => {
					throw new Error('locked');
				},
			},
			2_000,
		);
		expect(failing.coveredSince(1_000, failing.beginRead(), 2_000)).toBeNull();
		expect(journalFiles()).toHaveLength(1);
		// The old writer appends a smaller gap before the next boot; the claimed batch still wins.
		appendFileSync(path, '4000\n');

		await boot(commands, 9_000);
		expect(coveredSince(sqlite)).toBe(6_000);
		expect(journalFiles()).toEqual([]);
	});

	test('an append between the claim and its delete survives, and fences this boot', async () => {
		const { commands, sqlite } = database();
		await commands.recoverTelemetryCoverage({ now: 1_000 });
		await commands.closeTelemetrySession({});
		appendFileSync(path, '3000\n');
		const coverage = await boot(
			{
				...commands,
				recoverTelemetryCoverage: async (args) => {
					// The old process, still running, appends after this boot's rename.
					appendFileSync(path, '8000\n');
					return commands.recoverTelemetryCoverage(args);
				},
			},
			5_000,
		);
		expect(coveredSince(sqlite)).toBe(3_000);
		expect(readFileSync(path, 'utf8')).toBe('8000\n');
		// This boot's reads already apply it; the next boot applies it durably.
		expect(coverage.coveredSince(3_000, coverage.beginRead(), 5_000)).toBe(8_000);
		appendFileSync(path, 'torn');
		expect(coverage.coveredSince(3_000, coverage.beginRead(), 9_500)).toBe(9_500);
		expect(existsSync(path)).toBe(true);
	});
});
