import { dlopen, FFIType, type Pointer, read } from 'bun:ffi';
import { closeSync, openSync } from 'node:fs';

// An exclusive lock on a file that the operating system holds for this process and drops when the
// process ends, however it ends. The database writer lock is built on it: a lock that a process
// owns only by having written a file can be reclaimed by two contenders at once, because whoever
// deletes a dead holder's file may delete a live replacement instead (web-db-integrity-checks,
// the Writer-lock paragraph). Here nothing is ever deleted to take the lock over; a dead holder's
// lock is simply gone.
//
// Windows opens the file with no sharing at all, so a second open fails with a sharing violation
// until the holder's handle closes. Linux and macOS take flock(LOCK_EX | LOCK_NB) on a descriptor.
// The lock file itself is never removed: on POSIX, removing a locked file lets the next contender
// lock a new file at the same path while the old holder still holds the old one.

export interface OsFileLock {
	/** Gives the lock back. Idempotent. */
	release: () => void;
}

const GENERIC_READ_WRITE = 0xc0000000;
const OPEN_ALWAYS = 4;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const INVALID_HANDLE = 0xffffffffffffffffn;
const LOCK_EX_NB = 2 | 4;
const LOCK_UN = 8;

type Kernel32 = {
	CloseHandle: (handle: bigint) => number;
	CreateFileW: (
		path: Uint8Array,
		access: number,
		share: number,
		security: null,
		disposition: number,
		flags: number,
		template: null,
	) => bigint;
};
type Libc = { errno: () => number; flock: (fd: number, operation: number) => number };

/** EWOULDBLOCK: 11 on Linux (EAGAIN), 35 on macOS. */
const WOULD_BLOCK = process.platform === 'darwin' ? 35 : 11;

let kernel32: Kernel32 | undefined;
let libc: Libc | undefined;

function loadKernel32(): Kernel32 {
	kernel32 ??= dlopen('kernel32.dll', {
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
	}).symbols as unknown as Kernel32;
	return kernel32;
}

function loadLibc(): Libc {
	if (libc !== undefined) return libc;
	const darwin = process.platform === 'darwin';
	// The thread's errno lives behind a function: __errno_location on glibc, __error on macOS.
	const errnoSymbol = darwin ? '__error' : '__errno_location';
	const { symbols } = dlopen(darwin ? 'libSystem.B.dylib' : 'libc.so.6', {
		[errnoSymbol]: { args: [], returns: FFIType.ptr },
		flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
	});
	const errnoAt = symbols[errnoSymbol] as unknown as () => Pointer;
	libc = {
		errno: () => read.i32(errnoAt(), 0),
		flock: symbols.flock as unknown as Libc['flock'],
	};
	return libc;
}

function wide(path: string): Uint8Array {
	return new Uint8Array(Buffer.from(`${path}\0`, 'utf16le'));
}

/**
 * Why the unshared open failed, asked the ordinary way because GetLastError is not reliable across
 * an FFI boundary. Only a sharing violation (EBUSY) means another handle holds the file; an access
 * denial or any other error is a real failure, never reported as a holder (Morticia #46269).
 */
function plainOpenOutcome(path: string): 'free' | 'held' | Error {
	try {
		closeSync(openSync(path, 'r'));
		return 'free';
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === 'EBUSY') return 'held';
		return new Error(`could not take the lock on ${path} (${String(code ?? err)})`);
	}
}

const WINDOWS_OPEN_ATTEMPTS = 3;

function lockWindows(path: string): null | OsFileLock {
	const k32 = loadKernel32();
	let handle = INVALID_HANDLE;
	for (let attempt = 0; attempt < WINDOWS_OPEN_ATTEMPTS; attempt++) {
		handle = k32.CreateFileW(
			wide(path),
			GENERIC_READ_WRITE,
			0,
			null,
			OPEN_ALWAYS,
			FILE_ATTRIBUTE_NORMAL,
			null,
		);
		if (handle !== INVALID_HANDLE) break;
		const outcome = plainOpenOutcome(path);
		if (outcome === 'held') return null;
		if (outcome instanceof Error) throw outcome;
		// 'free': the holder let go between the two opens, so the unshared open is tried again.
	}
	if (handle === INVALID_HANDLE) throw new Error(`could not take the lock on ${path}`);
	let held = true;
	return {
		release: () => {
			if (!held) return;
			held = false;
			k32.CloseHandle(handle);
		},
	};
}

function lockPosix(path: string): null | OsFileLock {
	const fd = openSync(path, 'a');
	const c = loadLibc();
	if (c.flock(fd, LOCK_EX_NB) !== 0) {
		// Read straight after the call: only "would block" means another holder; ENOLCK, EINVAL
		// and the rest are failures to take the lock, never a holder (Morticia #46269).
		const errno = c.errno();
		closeSync(fd);
		if (errno === WOULD_BLOCK) return null;
		throw new Error(`could not take the lock on ${path} (flock errno ${String(errno)})`);
	}
	let held = true;
	return {
		release: () => {
			if (!held) return;
			held = false;
			c.flock(fd, LOCK_UN);
			closeSync(fd);
		},
	};
}

/**
 * Takes the exclusive lock on a file, creating the file when it is missing.
 * @param path - The lock file.
 * @returns The held lock, or null when another process (or another handle here) holds it.
 */
export function tryLockFileExclusive(path: string): null | OsFileLock {
	return process.platform === 'win32' ? lockWindows(path) : lockPosix(path);
}
