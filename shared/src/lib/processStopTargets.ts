/** The processes one stop has taken hold of (processStop.ts): pausing, naming and watching them. */

import { setTimeout as sleep } from 'node:timers/promises';

import type { HeldProcess, StopOutcome } from './processHold.ts';
import type { OwnedParent, ProcessIdentity } from './processOwnership.ts';
import type { ProcessTableEntry } from './processTable.ts';

export interface Target {
	held: HeldProcess;
	identity: ProcessIdentity;
	outcome?: StopOutcome;
	/** Whether it is paused; undefined until that was tried. */
	paused?: boolean;
}

export type Targets = ReadonlyMap<string, Target>;

/**
 * Pauses whatever hasn't been tried yet, parents before their children, where the platform can.
 * A paused script can't run its next command when the one it waits for is stopped.
 * @param targets The processes held so far.
 * @returns True when one was paused, so the list has to be read again for what it had started.
 */
export async function pausePending(targets: Targets): Promise<boolean> {
	let pausedAny = false;
	for (const target of targets.values()) {
		const { held, outcome, paused } = target;
		if (held.pause === undefined || outcome !== undefined || paused !== undefined) continue;
		target.paused = await held.pause();
		pausedAny ||= target.paused;
	}
	return pausedAny;
}

/** Lets every process run on that was paused and then not stopped, so none is left paused. */
export async function resumeUnstopped(targets: Targets): Promise<void> {
	for (const { held, outcome, paused } of targets.values()) {
		const unstopped = outcome === undefined || outcome === 'refused';
		if (paused === true && unstopped) await held.resume?.();
	}
}

export function asParents(targets: Targets): OwnedParent[] {
	return [...targets.values()].map(({ held, identity }) => ({
		...identity,
		held: held.keepsNumber,
	}));
}

/** A process opened by number has no name until the list gives one. */
export function nameFrom(table: readonly ProcessTableEntry[], target: Target): void {
	const { identity } = target;
	if (identity.name !== undefined) return;
	const row = table.find(
		({ pid, startId }) => pid === identity.pid && startId === identity.startId,
	);
	if (row?.name !== undefined) target.identity = { ...identity, name: row.name };
}

/** The numbers of those still running after `timeoutMs`, or none as soon as all have ended. */
export async function stillRunning(
	targets: readonly Target[],
	timeoutMs: number,
): Promise<number[]> {
	const deadline = Date.now() + timeoutMs;
	const isRunning = ({ held, outcome }: Target): boolean =>
		outcome !== 'changed' && outcome !== 'gone' && !held.hasExited();
	let running = targets.filter(isRunning);
	while (running.length > 0 && Date.now() < deadline) {
		await sleep(25);
		running = running.filter(isRunning);
	}
	return running.map(({ identity }) => identity.pid);
}
