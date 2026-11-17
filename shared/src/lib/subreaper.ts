/**
 * Linux child-subreaper containment for one process tree.
 *
 * A process marked PR_SET_CHILD_SUBREAPER receives every orphan in its subtree: a detached child
 * whose parent exits is reparented to it, not to init. So once the command it started has exited,
 * its remaining children are exactly what the command left running, and none can be missed by
 * timing, as sampling the process table could.
 */
import { readdirSync, readFileSync } from 'node:fs';

const PR_SET_CHILD_SUBREAPER = 36;

/** Mark this process a child subreaper. Null on success, else why it couldn't be. */
export async function becomeSubreaper(): Promise<null | string> {
	if (process.platform !== 'linux') return 'a child subreaper is available only on Linux';
	try {
		const { dlopen, FFIType } = await import('bun:ffi');
		const libc = dlopen('libc.so.6', {
			prctl: {
				args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64],
				returns: FFIType.i32,
			},
		});
		const set = libc.symbols.prctl(PR_SET_CHILD_SUBREAPER, 1n, 0n, 0n, 0n);
		return set === 0 ? null : 'prctl(PR_SET_CHILD_SUBREAPER) failed';
	} catch (err) {
		return `libc could not be loaded for prctl (${err instanceof Error ? err.message : String(err)})`;
	}
}

/** This process's children that are still running; a zombie can no longer write anything. */
function liveChildren(): number[] {
	const children: number[] = [];
	for (const name of readdirSync('/proc')) {
		if (!/^\d+$/.test(name)) continue;
		let stat: string;
		try {
			stat = readFileSync(`/proc/${name}/stat`, 'utf8');
		} catch {
			continue;
		}
		// `pid (comm) state ppid ...`; comm may hold spaces and parentheses, so read after the last.
		const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
		if (Number(fields[1]) === process.pid && fields[0] !== 'Z') children.push(Number(name));
	}
	return children;
}

/**
 * Let the tree finish on its own for `graceMs`, then kill what remains, repeating as orphans of
 * killed processes arrive, until no child is left or `timeoutMs` passes.
 */
export async function endChildren(
	graceMs: number,
	timeoutMs: number,
): Promise<{ quiet: boolean; stopped: number[] }> {
	const graceEnds = Date.now() + graceMs;
	while (liveChildren().length > 0 && Date.now() < graceEnds) await Bun.sleep(25);
	const stopped = new Set<number>();
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const children = liveChildren();
		if (children.length === 0) return { quiet: true, stopped: [...stopped] };
		if (Date.now() > deadline) return { quiet: false, stopped: [...stopped] };
		killEach(children, stopped);
		await Bun.sleep(25);
	}
}

/** Kill each of `pids`, adding every one that was still there to `stopped`. */
function killEach(pids: number[], stopped: Set<number>): void {
	for (const pid of pids) {
		try {
			process.kill(pid, 'SIGKILL');
			stopped.add(pid);
		} catch {
			// Already gone between the read and the kill.
		}
	}
}
