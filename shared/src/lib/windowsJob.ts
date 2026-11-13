/**
 * A Windows job object around one process tree, so everything it started can be listed and ended.
 *
 * Sampling the process table links a descendant only through parents seen alive, and a detached
 * child whose intermediate (`bun spawn.ts`) started it and exited between samples could not be
 * linked at all: four runs in five escaped. A process in a job takes every process it later
 * creates into the same job, unless one is created to break away and the job allows it, which this
 * one doesn't. Assigning a shell after it has started leaves a window in which it can create a
 * process outside the job (Roger, 08c19325), so the job is named: the parent creates it, and the
 * contained launcher joins it by name before it starts anything (containedLauncher.ts). Once the
 * launcher exits, the job's own count says exactly what is still running.
 */

const JOB_OBJECT_ASSIGN_PROCESS = 0x0001;
/** GetCurrentProcess()'s pseudo handle, (HANDLE)-1. */
const CURRENT_PROCESS = 0xffff_ffff_ffff_ffffn;
const JOB_BASIC_ACCOUNTING = 1;
const JOB_BASIC_PROCESS_ID_LIST = 3;
/** JOBOBJECT_BASIC_ACCOUNTING_INFORMATION is 48 bytes; ActiveProcesses is the ULONG at 40. */
const ACCOUNTING_SIZE = 48;
const ACTIVE_PROCESSES_OFFSET = 40;
const MAX_LISTED_PIDS = 256;

interface JobApi {
	AssignProcessToJobObject: (job: bigint, process: bigint) => number;
	CloseHandle: (handle: bigint) => number;
	CreateJobObjectW: (attributes: null, name: Uint8Array) => bigint;
	OpenJobObjectW: (access: number, inherit: number, name: Uint8Array) => bigint;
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
			OpenJobObjectW: { args: [FFIType.u32, FFIType.i32, FFIType.ptr], returns: FFIType.u64 },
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

/** A NUL-terminated UTF-16 string for a W function. */
function wide(text: string): Uint8Array {
	return new Uint8Array(Buffer.from(`${text}\0`, 'utf16le'));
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

function activeCount(lib: JobApi, job: bigint): null | number {
	const buffer = new Uint8Array(ACCOUNTING_SIZE);
	if (
		lib.QueryInformationJobObject(job, JOB_BASIC_ACCOUNTING, buffer, buffer.length, null) === 0
	) {
		return null;
	}
	return new DataView(buffer.buffer).getUint32(ACTIVE_PROCESSES_OFFSET, true);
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
 * Create a named job for a step. Null means it could not be made, and the step must not run.
 * @param name A name unique to this step.
 */
export async function createNamedJob(name: string): Promise<null | ProcessJob> {
	const lib = await loadApi();
	if (lib === null) return null;
	const job = lib.CreateJobObjectW(null, wide(name));
	if (job === 0n) return null;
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

/**
 * Join the calling process to a named job, before it starts anything. Null on success, else why.
 * @param name The job the parent created for this step.
 */
export async function assignSelfToJob(name: string): Promise<null | string> {
	const lib = await loadApi();
	if (lib === null) return 'kernel32 could not be loaded for the job object';
	const job = lib.OpenJobObjectW(JOB_OBJECT_ASSIGN_PROCESS, 0, wide(name));
	if (job === 0n) return `the job object ${name} could not be opened`;
	const assigned = lib.AssignProcessToJobObject(job, CURRENT_PROCESS) !== 0;
	lib.CloseHandle(job);
	return assigned ? null : `this process could not join the job object ${name}`;
}
