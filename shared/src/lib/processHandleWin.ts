/**
 * One Windows process, opened by number and then known only by its handle.
 *
 * A process number is not an identity: Windows gives it to a new process as soon as the old one is
 * gone. It cannot do that while a handle to the old one is open. So the number is read once, to
 * open the handle; the start time, the parent, the exit check and the stop all go through that
 * handle, and nothing can take the number in between.
 */

import { dlopen, FFIType } from 'bun:ffi';

const PROCESS_TERMINATE = 0x0001;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SYNCHRONIZE = 0x0010_0000;
const WAIT_OBJECT_0 = 0;

/** PROCESS_BASIC_INFORMATION on x64: 48 bytes, ending with the process's number and its parent's. */
const BASIC_INFORMATION = 0;
const BASIC_INFORMATION_SIZE = 48;
const OFFSET_PID = 32;
const OFFSET_PARENT_PID = 40;

interface ProcessApi {
	CloseHandle: (handle: bigint) => number;
	GetProcessTimes: (
		handle: bigint,
		creation: Uint8Array,
		exit: Uint8Array,
		kernel: Uint8Array,
		user: Uint8Array,
	) => number;
	NtQueryInformationProcess: (
		handle: bigint,
		kind: number,
		buffer: Uint8Array,
		size: number,
		written: null,
	) => number;
	OpenProcess: (access: number, inherit: number, pid: number) => bigint;
	TerminateProcess: (handle: bigint, exitCode: number) => number;
	WaitForSingleObject: (handle: bigint, milliseconds: number) => number;
}

let loaded: null | ProcessApi | undefined;

/** Null means the calls are unavailable, and then no process can be verified or stopped. */
function loadApi(): null | ProcessApi {
	if (loaded !== undefined) return loaded;
	try {
		const kernel32 = dlopen('kernel32.dll', {
			CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
			GetProcessTimes: {
				args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
				returns: FFIType.i32,
			},
			OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
			TerminateProcess: { args: [FFIType.u64, FFIType.u32], returns: FFIType.i32 },
			WaitForSingleObject: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u32 },
		});
		const ntdll = dlopen('ntdll.dll', {
			NtQueryInformationProcess: {
				args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
				returns: FFIType.i32,
			},
		});
		loaded = { ...kernel32.symbols, ...ntdll.symbols } as unknown as ProcessApi;
	} catch {
		loaded = null;
	}
	return loaded;
}

/** The creation time behind an open handle, as the FILETIME token the process table uses. */
function creationTime(api: ProcessApi, handle: bigint): string | undefined {
	const creation = new Uint8Array(8);
	const unused = [new Uint8Array(8), new Uint8Array(8), new Uint8Array(8)] as const;
	if (api.GetProcessTimes(handle, creation, ...unused) === 0) return undefined;
	return new DataView(creation.buffer).getBigUint64(0, true).toString();
}

/** The process's own number and its parent's, from the process itself. */
function processNumbers(
	api: ProcessApi,
	handle: bigint,
): { pid: number; ppid: number } | undefined {
	const info = new Uint8Array(BASIC_INFORMATION_SIZE);
	const size = BASIC_INFORMATION_SIZE;
	const status = api.NtQueryInformationProcess(handle, BASIC_INFORMATION, info, size, null);
	if (status !== 0) return undefined;
	const view = new DataView(info.buffer);
	return {
		pid: Number(view.getBigUint64(OFFSET_PID, true)),
		ppid: Number(view.getBigUint64(OFFSET_PARENT_PID, true)),
	};
}

export interface WindowsProcess {
	hasExited: () => boolean;
	/** The number of the process that started it, which may since belong to another. */
	ppid: number;
	/** Closes the handle; the number can be reused from then on. */
	release: () => void;
	startId: string;
	/** Asks Windows to end this process. False when it refuses. */
	terminate: () => boolean;
}

/**
 * Opens the process that holds `pid` now.
 * @param pid The process number.
 * @returns The process, or null when there is none, or it can't be opened far enough to identify.
 */
export function openWindowsProcess(pid: number): null | WindowsProcess {
	const api = loadApi();
	if (api === null) return null;
	const query = PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE;
	let handle = api.OpenProcess(query | PROCESS_TERMINATE, 0, pid);
	const mayTerminate = handle !== 0n;
	if (!mayTerminate) handle = api.OpenProcess(query, 0, pid);
	if (handle === 0n) return null;
	const startId = creationTime(api, handle);
	const numbers = processNumbers(api, handle);
	// Windows ignores a number's last two bits, so a damaged one opens its neighbour.
	if (startId === undefined || numbers?.pid !== pid) {
		api.CloseHandle(handle);
		return null;
	}
	let open = true;
	return {
		hasExited: () => open && api.WaitForSingleObject(handle, 0) === WAIT_OBJECT_0,
		ppid: numbers.ppid,
		release: () => {
			if (!open) return;
			open = false;
			api.CloseHandle(handle);
		},
		startId,
		terminate: () => open && mayTerminate && api.TerminateProcess(handle, 1) !== 0,
	};
}
