/**
 * The processes a reaper has proven to belong to its run, each held open.
 *
 * Holding matters on Windows: while a process is held its number can't be given to another, so a
 * shell that started a server and exited still vouches for that server on the next reading. A
 * process that has exited is let go once a reading begun after its exit has shown every child it
 * left, each with a start time, so a long run doesn't collect one open handle per command.
 */

import type { RecordedProcess } from './processSurvivors.ts';
import type { ProcessTableEntry } from './processTable.ts';

import { type HeldProcess, holdProcess, type OpenProcess } from './processHold.ts';
import {
	findOwned,
	identityKey,
	type OwnedParent,
	type ProcessIdentity,
	unprovenChildren,
} from './processOwnership.ts';

interface Tracked {
	/** When the process was first seen to have exited, in Unix milliseconds. */
	exitedBy?: number;
	held: HeldProcess;
	identity: ProcessIdentity;
}

export class OwnedProcesses {
	private closed = false;
	private readonly holds = new Map<string, Tracked>();
	private readonly open: OpenProcess;
	/** Everything ever proven to belong, kept after its hold is let go. */
	private readonly seen = new Map<string, ProcessIdentity>();

	constructor(open: OpenProcess) {
		this.open = open;
	}

	/** Adds a process already proven to belong, and takes over its hold. */
	add(held: HeldProcess, identity: ProcessIdentity = held.identity): void {
		const key = identityKey(identity);
		if (this.closed || this.holds.has(key)) {
			held.release();
			return;
		}
		this.holds.set(key, { held, identity });
		if (!this.seen.has(key)) this.seen.set(key, identity);
	}

	/** Marks what has exited. Call before a reading starts, so that reading can settle it. */
	noteExits(): void {
		for (const tracked of this.holds.values()) {
			if (tracked.exitedBy === undefined && tracked.held.hasExited()) {
				tracked.exitedBy = Date.now();
			}
		}
	}

	/**
	 * Adds every process a reading proves to belong, then lets go of what had exited before it.
	 * @param table The reading.
	 * @param startedAt When that reading began.
	 */
	async extend(table: readonly ProcessTableEntry[], startedAt: number): Promise<void> {
		const spared = new Set([process.pid]);
		for (const found of findOwned(table, this.parents(), spared)) {
			const held = await holdProcess(found, this.open);
			if (held !== null) this.add(held, found);
		}
		const unproven = unprovenChildren(table, this.parents(), spared);
		const unsettled = new Set(unproven.map(({ ppid }) => ppid));
		for (const [key, { exitedBy, held, identity }] of this.holds) {
			if (exitedBy === undefined || exitedBy >= startedAt) continue;
			if (unsettled.has(identity.pid)) continue;
			this.holds.delete(key);
			held.release();
		}
	}

	private parents(): OwnedParent[] {
		return [...this.holds.values()].map(({ held, identity }) => ({
			...identity,
			held: held.keepsNumber,
		}));
	}

	/** The processes still held, each parent before its children. */
	current(): ProcessIdentity[] {
		return [...this.holds.values()].map(({ identity }) => identity);
	}

	/** Every process ever proven to belong, the root first. */
	recorded(): RecordedProcess[] {
		return [...this.seen.values()];
	}

	/** Lets go of everything; anything added later is let go at once. */
	close(): void {
		this.closed = true;
		for (const { held } of this.holds.values()) held.release();
		this.holds.clear();
	}
}
