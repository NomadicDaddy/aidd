import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { acquireWriterLock } from '../../backend/src/db/writerLock.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The writer lock was a JSON file a process owned by having created it, and a dead holder's file
// was deleted to take it over. Two contenders that both judged the holder dead could each delete
// what the other had just created, and both "acquired" (web-db-integrity-checks, the Writer-lock
// paragraph).
// Ownership is now an OS lock the system drops when the holder dies; the JSON file is a record.

const DEAD_PID = 2_147_483_646;
const MODULE = resolve(import.meta.dir, '../../backend/src/db/writerLock.ts');

async function tempDbPath(): Promise<string> {
	return join(await testTempDir('aidd-writerlock-'), 'aidd-panel.db');
}

/** A child process that waits for `go`, tries the lock, prints the outcome, then holds it. */
async function contender(dbPath: string, go: string) {
	const script = join(resolve(dbPath, '..'), `contender-${crypto.randomUUID()}.ts`);
	await writeFile(
		script,
		[
			`import { existsSync } from 'node:fs';`,
			`import { acquireWriterLock } from ${JSON.stringify(MODULE)};`,
			`while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(5);`,
			'try {',
			`\tacquireWriterLock(${JSON.stringify(dbPath)});`,
			"\tconsole.log('acquired');",
			'} catch {',
			"\tconsole.log('refused');",
			'}',
			'await Bun.sleep(60_000);',
			'',
		].join('\n'),
	);
	const proc = Bun.spawn([process.execPath, script], { stdout: 'pipe', windowsHide: true });
	const reader = proc.stdout.getReader();
	const outcome = (async () => {
		const { value } = await reader.read();
		return new TextDecoder().decode(value).trim();
	})();
	return { outcome, proc };
}

async function holdInChild(dbPath: string) {
	const go = `${dbPath}.go-${crypto.randomUUID()}`;
	await writeFile(go, '');
	const child = await contender(dbPath, go);
	expect(await child.outcome).toBe('acquired');
	return child.proc;
}

/**
 * Makes a file readable but not removable. Windows: hold it open sharing read only, so a delete is
 * refused. POSIX: make its folder read-only, so an unlink is refused.
 */
async function blockRemoval(path: string): Promise<() => Promise<void>> {
	if (process.platform === 'win32') {
		const { dlopen, FFIType } = await import('bun:ffi');
		const { symbols } = dlopen('kernel32.dll', {
			CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
			CreateFileW: {
				args: [
					FFIType.ptr,
					FFIType.u32,
					FFIType.u32,
					FFIType.ptr,
					FFIType.u32,
					FFIType.u32,
					FFIType.ptr,
				],
				returns: FFIType.u64,
			},
		});
		const wide = new Uint8Array(Buffer.from(`${path}\0`, 'utf16le'));
		// GENERIC_READ, FILE_SHARE_READ only, OPEN_EXISTING.
		const handle = symbols.CreateFileW(wide, 0x80000000, 1, null, 3, 0x80, null) as bigint;
		expect(handle).not.toBe(0xffffffffffffffffn);
		return () => {
			symbols.CloseHandle(handle);
			return Promise.resolve();
		};
	}
	const dir = resolve(path, '..');
	await chmod(dir, 0o555);
	return () => chmod(dir, 0o755);
}

describe('acquireWriterLock', () => {
	test('writes a pid-stamped record on acquire and removes it on release', async () => {
		const dbPath = await tempDbPath();
		const lock = acquireWriterLock(dbPath);
		const payload = JSON.parse(await readFile(lock.path, 'utf8')) as { pid: number };
		expect(payload.pid).toBe(process.pid);
		lock.release();
		expect(existsSync(lock.path)).toBe(false);
	});

	test('release is idempotent and the lock can be re-acquired afterwards', async () => {
		const dbPath = await tempDbPath();
		const first = acquireWriterLock(dbPath);
		first.release();
		first.release();
		const second = acquireWriterLock(dbPath);
		expect(existsSync(second.path)).toBe(true);
		second.release();
	});

	test('rejects a second acquisition from the same process', async () => {
		const dbPath = await tempDbPath();
		const lock = acquireWriterLock(dbPath);
		try {
			expect(() => acquireWriterLock(dbPath)).toThrow(
				/already holds the database writer lock/,
			);
		} finally {
			lock.release();
		}
	});

	test('a left-over record decides nothing: dead, malformed, empty or live-looking', async () => {
		const dbPath = await tempDbPath();
		for (const record of [
			JSON.stringify({ host: 'crashed-host', pid: DEAD_PID, startedAt: 1 }),
			'{',
			'',
			JSON.stringify({ host: hostname(), pid: process.pid + 1, startedAt: Date.now() }),
		]) {
			await writeFile(`${dbPath}.lock`, record);
			const lock = acquireWriterLock(dbPath);
			const payload = JSON.parse(await readFile(lock.path, 'utf8')) as { pid: number };
			expect(payload.pid).toBe(process.pid);
			lock.release();
		}
	});

	test('a live holder in another process is refused, and named', async () => {
		const dbPath = await tempDbPath();
		const holder = await holdInChild(dbPath);
		try {
			expect(() => acquireWriterLock(dbPath)).toThrow(
				new RegExp(`Another aidd backend \\(pid ${String(holder.pid)} `),
			);
		} finally {
			holder.kill();
			await holder.exited;
		}
	});

	test('a holder that dies without releasing holds nothing', async () => {
		const dbPath = await tempDbPath();
		const holder = await holdInChild(dbPath);
		holder.kill('SIGKILL');
		await holder.exited;
		const lock = acquireWriterLock(dbPath);
		lock.release();
	});

	test('two contenders released together after a dead holder: exactly one acquires', async () => {
		const dbPath = await tempDbPath();
		await writeFile(
			`${dbPath}.lock`,
			JSON.stringify({ host: hostname(), pid: DEAD_PID, startedAt: Date.now() }),
		);
		const go = `${dbPath}.go`;
		const contenders = [await contender(dbPath, go), await contender(dbPath, go)];
		await sleep(200);
		await writeFile(go, '');
		try {
			const outcomes = await Promise.all(contenders.map((c) => c.outcome));
			expect(outcomes.sort()).toEqual(['acquired', 'refused']);
		} finally {
			for (const c of contenders) c.proc.kill();
			await Promise.all(contenders.map((c) => c.proc.exited));
		}
	});

	test("an older holder's release leaves a later holder's record alone", async () => {
		const dbPath = await tempDbPath();
		const lock = acquireWriterLock(dbPath);
		const later = JSON.stringify({ host: hostname(), pid: 1, startedAt: 1, token: 'later' });
		await writeFile(lock.path, later);
		lock.release();
		expect(await readFile(lock.path, 'utf8')).toBe(later);
	});

	// Removing the record is only tidying: when it fails, release must still give the OS lock back,
	// or the process keeps the database with its exit listener already gone (Roger #46276).
	test('release gives the lock back even when the record cannot be removed', async () => {
		const dbPath = await tempDbPath();
		const lock = acquireWriterLock(dbPath);
		const undo = await blockRemoval(lock.path);
		try {
			expect(() => lock.release()).not.toThrow();
		} finally {
			await undo();
		}
		const again = acquireWriterLock(dbPath);
		again.release();
	});

	// The OS lock was taken before the record write; a write that throws must give it back, or the
	// process holds the database with no way to release it (Morticia #46269).
	test('a record that cannot be written gives the lock back', async () => {
		const dbPath = await tempDbPath();
		await mkdir(`${dbPath}.lock`);
		expect(() => acquireWriterLock(dbPath)).toThrow();
		await removeTempTree(`${dbPath}.lock`);
		const lock = acquireWriterLock(dbPath);
		lock.release();
	});
});
