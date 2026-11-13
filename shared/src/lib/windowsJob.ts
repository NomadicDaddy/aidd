/**
 * A Windows job object around one process tree, so everything it started can be listed and ended.
 *
 * Sampling the process table links a descendant only through parents seen alive, and a detached
 * child whose intermediate (`bun spawn.ts`) started it and exited between samples could not be
 * linked at all: four runs in five escaped. A process assigned to a job takes every process it
 * later creates into the same job, unless one is created to break away and the job allows it, which
 * this one doesn't. So once the root exits, the job's own count says exactly what is still running.
 */

const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_TERMINATE = 0x0001;
const JOB_BASIC_ACCOUNTING = 1;
const JOB_BASIC_PROCESS_ID_LIST = 3;
/** JOBOBJECT_BASIC_ACCOUNTING_INFORMATION is 48 bytes; ActiveProcesses is the ULONG at 40. */
const ACCOUNTING_SIZE = 48;
const ACTIVE_PROCESSES_OFFSET = 40;
const MAX_LISTED_PIDS = 256;

interface JobApi {
	AssignProcessToJobObject: (job: bigint, process: bigint) => number;
	CloseHandle: (handle: bigint) => number;
	CreateJobObjectW: (attributes: null, name: null) => bigint;
	OpenProcess: (access: number, inherit: number, pid: number) => bigint;
	QueryInformationJobObject: (
		job: bigint,
		kind: number,
		buffer: Uint8Array,
		length: number,
		returned: null,
	) => number;
	TerminateJobObject: (job: bigint, exitCode: number) => number;
}

let api: JobApi | null | undefined;

async function loadApi(): Promise<JobApi | null> {
	if (api !== undefined) return api;
	try {
		const { dlopen, FFIType } = await import('bun:ffi');
		const lib = dlopen('kernel32.dll', {
			AssignProcessToJobObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.i32 },
			CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
			CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
			OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
			QueryInformationJobObject: {
				args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
				returns: FFIType.i32,
			},
			TerminateJobObject: { args: [FFIType.u64, FFIType.u32], returns: FFIType.i32 },
		});
		api = lib.symbols as unknown as JobApi;
	} catch {
		api = null;
	}
	return api;
}

export interface ProcessJob {
	/** Close the job handle. */
	close: () => void;
	/**
	 * Let the job drain for `graceMs` (a console host or a shell's last helper is often still
	 * exiting), then end whatever remains and confirm it is empty within `timeoutMs`.
	 */
	empty: (graceMs: number, timeoutMs: number) => Promise<{ ended: number[] } | { error: string }>;
}

/** Poll until the job is empty or the time is up: the remaining count, or null if unreadable. */
async function drain(lib: JobApi, job: bigint, ms: number): Promise<null | number> {
	const deadline = Date.now() + ms;
	for (;;) {
		const active = activeCount(lib, job);
		if (active === null || active === 0 || Date.now() >= deadline) return active;
		await Bun.sleep(25);
	}
}

function activeCount(lib: JobApi, job: bigint): null | number {
	const buffer = new Uint8Array(ACCOUNTING_SIZE);
	if (
		lib.QueryInformationJobObject(job, JOB_BASIC_ACCOUNTING, buffer, buffer.length, null) === 0
	) {
		return null;
	}
	return new DataView(buffer.buffer).getUint32(ACTIVE_PROCESSES_OFFSET, true);
}

function listedPids(lib: JobApi, job: bigint): number[] {
	const buffer = new Uint8Array(8 + 8 * MAX_LISTED_PIDS);
	const kind = JOB_BASIC_PROCESS_ID_LIST;
	if (lib.QueryInformationJobObject(job, kind, buffer, buffer.length, null) === 0) return [];
	const view = new DataView(buffer.buffer);
	const listed = Math.min(view.getUint32(4, true), MAX_LISTED_PIDS);
	const pids: number[] = [];
	for (let index = 0; index < listed; index += 1) {
		pids.push(Number(view.getBigUint64(8 + 8 * index, true)));
	}
	return pids;
}

/**
 * Put a running process into a new job. Null means the job could not be made or joined, and the
 * caller must treat its tree as unchecked.
 * @param pid The root process, just spawned.
 */
export async function jobForProcess(pid: number): Promise<null | ProcessJob> {
	const lib = await loadApi();
	if (lib === null) return null;
	const job = lib.CreateJobObjectW(null, null);
	if (job === 0n) return null;
	const handle = lib.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
	const assigned = handle !== 0n && lib.AssignProcessToJobObject(job, handle) !== 0;
	if (handle !== 0n) lib.CloseHandle(handle);
	if (!assigned) {
		lib.CloseHandle(job);
		return null;
	}
	return {
		close: () => {
			lib.CloseHandle(job);
		},
		empty: async (graceMs, timeoutMs) => {
			const unread = { error: 'the job object could not be queried' };
			const settled = await drain(lib, job, graceMs);
			if (settled === null) return unread;
			if (settled === 0) return { ended: [] };
			const ended = listedPids(lib, job);
			lib.TerminateJobObject(job, 1);
			const left = await drain(lib, job, timeoutMs);
			if (left === null) return unread;
			if (left > 0) {
				return {
					error: `${String(left)} process(es) were still running after they were ended`,
				};
			}
			return { ended };
		},
	};
}
