/**
 * Comparing process start times.
 *
 * Each platform's process list formats a start time its own way, so two are comparable only when
 * the same source wrote both. Anything that can't be compared answers "not known", and every caller
 * treats that as "not ours".
 */

import { uptime } from 'node:os';

type StartSource = 'native' | 'proc' | 'ps' | 'wmi';

/** Which lister wrote a start-time token: each formats it its own way. */
function startSource(token: string): StartSource {
	if (token.startsWith('proc:')) return 'proc';
	if (/^\d+$/.test(token)) return 'native';
	return /^\d{14}\.\d+$/.test(token) ? 'wmi' : 'ps';
}

/** Can two start-time tokens be compared: both present, and both from the same lister? */
export function sameStartSource(a: string | undefined, b: string | undefined): boolean {
	return a !== undefined && b !== undefined && startSource(a) === startSource(b);
}

/** A token as a number that grows with time, comparable only within one source. */
function startOrder(token: string): bigint | undefined {
	switch (startSource(token)) {
		case 'native':
			return BigInt(token);
		case 'proc':
			return /^proc:\d+$/.test(token) ? BigInt(token.slice(5)) : undefined;
		case 'ps': {
			const parsed = Date.parse(token);
			return Number.isNaN(parsed) ? undefined : BigInt(parsed);
		}
		case 'wmi':
			return BigInt(token.replace('.', ''));
	}
}

/**
 * Did `child` start no earlier than `parent`? A process can't be older than the one that started
 * it, so an older one naming this number as its parent belongs to the number's previous owner.
 * @param parent The parent's start-time token.
 * @param child The child's start-time token.
 * @returns True only when both are known and comparable; a missing time never passes.
 */
export function startedNoEarlier(parent: string | undefined, child: string | undefined): boolean {
	if (parent === undefined || child === undefined || !sameStartSource(parent, child)) {
		return false;
	}
	const parentOrder = startOrder(parent);
	const childOrder = startOrder(child);
	return parentOrder !== undefined && childOrder !== undefined && childOrder >= parentOrder;
}

/** 100ns ticks between 1601-01-01, where a FILETIME starts, and the Unix epoch. */
const FILETIME_UNIX_EPOCH = 116_444_736_000_000_000n;
/** /proc counts start times from boot in USER_HZ, which Linux fixes at 100 for user space. */
const PROC_TICK_MS = 10;

/**
 * A start-time token as Unix milliseconds.
 * @param token The start-time token.
 * @returns The time, or undefined when the token does not give one.
 */
export function startTimeMs(token: string): number | undefined {
	const order = startOrder(token);
	if (order === undefined) return undefined;
	switch (startSource(token)) {
		case 'native':
			return Number((order - FILETIME_UNIX_EPOCH) / 10_000n);
		case 'proc':
			return Date.now() - uptime() * 1000 + Number(order) * PROC_TICK_MS;
		case 'ps':
			return Number(order);
		case 'wmi':
			return undefined;
	}
}
