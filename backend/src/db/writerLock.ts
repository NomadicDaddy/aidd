import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';

import { tryLockFileExclusive } from './osFileLock.ts';

// Single-writer guard for the control-panel database. SQLite with WAL tolerates concurrent
// readers, but aidd's design assumes exactly one process owns the write path (run/telemetry/
// director state flows through it). A second backend pointed at the same data directory would
// interleave writes and defeat the reconciliation invariants.
//
// Ownership is an operating-system lock on `<db>.writer`, held for the WriterLock's whole life and
// dropped by the OS when the process ends, however it ends. Nothing is ever deleted to take it
// over, so two contenders can't both reclaim a dead holder (web-db-integrity-checks, the
// Writer-lock paragraph): a stale lock simply isn't held. The `<db>.lock` sidecar is diagnostics
// only (who holds it, since when), stamped with a per-acquisition token so a holder removes only
// its own.

export interface WriterLock {
	readonly path: string;
	/** Idempotently release the lock if this process still owns it. */
	release(): void;
}

// Locks held by THIS process, keyed by canonical lock path. The OS lock already refuses a second
// handle, but this keeps the clearer same-process message.
const heldLocks = new Set<string>();

interface LockPayload {
	host: string;
	pid: number;
	startedAt: number;
	token: string;
}

function readSidecar(sidecarPath: string): null | Partial<LockPayload> {
	try {
		return JSON.parse(readFileSync(sidecarPath, 'utf8')) as Partial<LockPayload>;
	} catch {
		return null;
	}
}

function heldError(dbPath: string, sidecarPath: string): Error {
	const holder = readSidecar(sidecarPath);
	const who =
		typeof holder?.pid === 'number'
			? `pid ${String(holder.pid)} on ${String(holder.host ?? 'unknown host')}`
			: 'a process that left no readable record';
	return new Error(
		`Another aidd backend (${who}) already holds the database writer lock for ${dbPath}. ` +
			`Only one backend may write to ${dbPath} at a time. Stop the other instance ` +
			'(bun run stop:web) before starting a new one.',
	);
}

/**
 * Acquire the writer lock for the given database file. Throws if another backend holds it. A
 * holder that died, by any means, holds nothing, so there is nothing to reclaim.
 * @param dbPath - The database file.
 * @returns The held lock.
 */
export function acquireWriterLock(dbPath: string): WriterLock {
	const sidecarPath = resolve(`${dbPath}.lock`);
	if (heldLocks.has(sidecarPath)) {
		throw new Error(
			`This process already holds the database writer lock at ${sidecarPath}. Only one ` +
				`backend writer may run per process against ${dbPath}.`,
		);
	}
	const osLock = tryLockFileExclusive(resolve(`${dbPath}.writer`));
	if (osLock === null) throw heldError(dbPath, sidecarPath);
	heldLocks.add(sidecarPath);
	const payload: LockPayload = {
		host: hostname(),
		pid: process.pid,
		startedAt: Date.now(),
		token: randomUUID(),
	};
	// Whatever an earlier holder left is overwritten: the OS lock, not this file, says who owns it.
	// A record that can't be written gives the lock back before the error (Morticia #46269).
	try {
		writeFileSync(sidecarPath, `${JSON.stringify(payload)}\n`);
	} catch (err) {
		heldLocks.delete(sidecarPath);
		osLock.release();
		throw err;
	}

	let released = false;
	const release = (): void => {
		if (released) return;
		released = true;
		heldLocks.delete(sidecarPath);
		try {
			// Only this acquisition's record is removed, and before the lock is given back, so a
			// later holder's record is never touched.
			if (readSidecar(sidecarPath)?.token === payload.token) {
				rmSync(sidecarPath, { force: true });
			}
		} catch {
			// A record left behind is harmless: the next holder overwrites it.
		} finally {
			// The record is only a diagnostic: failing to tidy it never keeps the lock (Roger #46276).
			osLock.release();
		}
	};
	// Synchronous backstop for crash exits where the orderly shutdown path never runs; the OS
	// drops the lock itself on any exit, so this only tidies the record.
	const onExit = (): void => {
		release();
	};
	process.once('exit', onExit);

	return {
		path: sidecarPath,
		release(): void {
			process.removeListener('exit', onExit);
			release();
		},
	};
}
