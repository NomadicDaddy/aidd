#!/usr/bin/env bun
/**
 * Foreign-key integrity check for the web control-panel database.
 *
 * Enforces: DATA-007 -- run and pipeline rows hold denormalized project fields against discovered
 * projects, so the references those rows do carry must all resolve.
 */
import { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env, exit } from 'node:process';

import { formatForeignKeyViolation, getForeignKeyViolations } from '../backend/src/db/integrity.ts';

const repoRoot = resolve(import.meta.dir, '..');
const dbPath = join(repoRoot, 'data', 'aidd-panel.db');

async function fileExists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (err) {
		if (err instanceof Error && 'code' in err && err.code === 'ENOENT') {
			return false;
		}
		throw err;
	}
}

/**
 * Run the check. Returns the process exit code: 0 pass or skip, 1 foreign-key violations, 2 the
 * check could not run. A missing database is a skip, not a pass: its reason goes to `onSkip`, which
 * the entry point uses to tell the smokestack runner (gate-conventions.md, "Zero examined items").
 * Anything that throws, writing that report or opening the database included, is exit 2, never the
 * 1 reserved for findings (Roger #82082, Morticia #82084).
 */
export async function runWebDbIntegrity(
	databasePath: string = dbPath,
	onSkip: (reason: string) => void = () => {},
): Promise<number> {
	try {
		return await inspect(databasePath, onSkip);
	} catch (err) {
		console.error(
			`[FAIL] Web database integrity check could not run: ${(err as Error).message}`,
		);
		return 2;
	}
}

async function inspect(databasePath: string, onSkip: (reason: string) => void): Promise<number> {
	if (!(await fileExists(databasePath))) {
		const reason = 'Web database integrity check: data/aidd-panel.db does not exist.';
		console.log(`[SKIP] ${reason}`);
		onSkip(reason);
		return 0;
	}

	// The panel may hold the writer lock. Inspection must never migrate or modify its database.
	const sqlite = new Database(databasePath, { readonly: true });
	try {
		const violations = getForeignKeyViolations(sqlite);
		if (violations.length > 0) {
			console.error(
				`[FAIL] Web database foreign key violations detected: ${violations.length}`,
			);
			for (const violation of violations.slice(0, 20)) {
				console.error(`  ${formatForeignKeyViolation(violation)}`);
			}
			if (violations.length > 20) {
				console.error(`  ${violations.length - 20} additional violation(s) omitted.`);
			}
			return 1;
		}

		console.log('[OK] Web database integrity check passed.');
		return 0;
	} finally {
		sqlite.close();
	}
}

if (import.meta.main) {
	// The runner's skip report: read once and removed before anything runs, so only this entry point
	// can mark the step skipped.
	const skipReport = env['SMOKESTACK_SKIP_REPORT'];
	delete env['SMOKESTACK_SKIP_REPORT'];
	exit(
		await runWebDbIntegrity(dbPath, (reason) => {
			if (skipReport !== undefined) writeFileSync(skipReport, `${reason}\n`);
		}),
	);
}
