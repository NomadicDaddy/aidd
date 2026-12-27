import type { HeldProcess, StopOutcome } from '../../shared/src/lib/processHold.ts';
import type { ProcessIdentity } from '../../shared/src/lib/processOwnership.ts';
import type { StopDeps } from '../../shared/src/lib/processStop.ts';
import type { ProcessTableEntry } from '../../shared/src/lib/processTable.ts';

interface FakeProcess {
	/** False for a process Windows won't open: its row has no start time and it can't be held. */
	readable: boolean;
	exited: boolean;
	holds: number;
	paused: boolean;
	row: { startId: string } & ProcessTableEntry;
	stoppable: boolean;
	/** How many more readings of the list give its row no start time, though it can be opened. */
	untimedReadings: number;
}

/**
 * A machine's processes, without any real ones. Numbers are reused the way the platform does it:
 * Windows keeps a dead parent's number on its children and won't reuse a number while the old
 * process is held; POSIX hands orphans to init and has no such hold. This test process is always
 * there, started at time 1, so a child of it can be told from anything else.
 */
export class FakeMachine {
	/** The outcome of every stop that was sent, for the report a real one would log. */
	readonly log: { identity: ProcessIdentity; outcome: StopOutcome }[] = [];
	/** Names of the processes that were stopped, in order. */
	readonly stopped: string[] = [];
	/** Runs just before each reading of the list, to change the machine between readings. */
	beforeList: (() => void) | undefined;
	/** Runs just before each pause. */
	beforePause: ((name: string) => void) | undefined;
	/** Runs just before each stop. */
	beforeStop: ((name: string) => void) | undefined;
	/** Numbers that can't be opened, though the list gives their start time. */
	readonly unopenable = new Set<number>();
	/** Makes the next readings of the list fail. */
	listFails = false;
	private readonly platform: 'linux' | 'win32';
	private readonly processes: FakeProcess[] = [];

	constructor(platform: 'linux' | 'win32' = 'win32') {
		this.platform = platform;
		this.start('this-test', process.pid, 1, 1);
	}

	/** Starts a process at a given time. Throws when a hold keeps the number from being reused. */
	start(
		name: string,
		pid: number,
		ppid: number,
		startedAt: number,
		options: { readable?: boolean; stoppable?: boolean; untimedReadings?: number } = {},
	): void {
		const holder = this.processes.find((entry) => entry.row.pid === pid);
		if (holder !== undefined) {
			if (!holder.exited) throw new Error(`pid ${String(pid)} is running`);
			if (this.isPinned(holder)) throw new Error(`pid ${String(pid)} is held`);
			this.processes.splice(this.processes.indexOf(holder), 1);
		}
		const startId = this.platform === 'win32' ? String(startedAt) : `proc:${String(startedAt)}`;
		this.processes.push({
			exited: false,
			holds: 0,
			paused: false,
			readable: options.readable ?? true,
			row: { name, pid, ppid, startId },
			stoppable: options.stoppable ?? true,
			untimedReadings: options.untimedReadings ?? 0,
		});
	}

	exit(name: string): void {
		const found = this.named(name);
		found.exited = true;
		if (this.platform === 'win32') return;
		for (const { row } of this.processes) if (row.ppid === found.row.pid) row.ppid = 1;
	}

	isPaused(name: string): boolean {
		return this.named(name).paused;
	}

	/** True while that process keeps its number after its own exit. */
	holdsNumberOf(name: string): boolean {
		return this.processes.some((entry) => entry.row.name === name && this.isPinned(entry));
	}

	isRunning(name: string): boolean {
		return this.processes.some(({ exited, row }) => row.name === name && !exited);
	}

	identity(name: string): ProcessIdentity {
		return { ...this.named(name).row };
	}

	readonly listTable = async (): Promise<null | ProcessTableEntry[]> => {
		this.beforeList?.();
		if (this.listFails) return null;
		return this.processes
			.filter(({ exited }) => !exited)
			.map((entry) => {
				const { startId, ...rest } = entry.row;
				if (entry.untimedReadings === 0 && entry.readable) return { ...rest, startId };
				entry.untimedReadings = Math.max(0, entry.untimedReadings - 1);
				return rest;
			});
	};

	readonly open = async (pid: number): Promise<HeldProcess | null> => {
		const found = this.processes.find((entry) => entry.row.pid === pid);
		if (found === undefined || !found.readable || this.unopenable.has(pid)) return null;
		if (found.exited && !this.isPinned(found)) return null;
		found.holds += 1;
		let open = true;
		const { name: _name, ...identity } = found.row;
		return {
			hasExited: () => found.exited,
			identity,
			keepsNumber: this.platform === 'win32',
			release: () => {
				if (open) found.holds -= 1;
				open = false;
			},
			stop: async () => this.stop(found),
			// Windows can't pause a process, so its holds don't offer it.
			...(this.platform === 'linux' && {
				pause: async () => this.pause(found),
				resume: async () => {
					found.paused = false;
				},
			}),
		};
	};

	get deps(): StopDeps {
		return {
			listTable: this.listTable,
			open: this.open,
			report: (identity, outcome) => this.log.push({ identity, outcome }),
		};
	}

	private pause(found: FakeProcess): boolean {
		this.beforePause?.(found.row.name ?? '');
		found.paused = !found.exited;
		return found.paused;
	}

	private stop(found: FakeProcess): StopOutcome {
		const name = found.row.name ?? '';
		this.beforeStop?.(name);
		if (found.exited) {
			const reused = this.processes.some(
				(entry) => entry !== found && entry.row.pid === found.row.pid,
			);
			return reused ? 'changed' : 'gone';
		}
		if (!found.stoppable) return 'refused';
		this.exit(name);
		this.stopped.push(name);
		return 'stopped';
	}

	private isPinned({ holds }: FakeProcess): boolean {
		return this.platform === 'win32' && holds > 0;
	}

	private named(name: string): FakeProcess {
		const found = this.processes.find((entry) => entry.row.name === name);
		if (found === undefined) throw new Error(`no process named ${name}`);
		return found;
	}
}
