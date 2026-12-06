/**
 * The dispatch half of the deliveries record: for each target a hook group reached, the hooks
 * folder git resolves there and, for each hook the group delivers, the hash of the file git would
 * run and whether it is byte-identical to the delivered copy (delivered-guards-are-dispatched,
 * criteria 1 and 10). A guard can be committed and never run; this is what lets the record say so.
 *
 * It is kept apart from the lock-backed `roots` entries on purpose. Those are made from a target's
 * lock and drive the lockless allowance, lost-delivery and departed findings; a target with no
 * lock is still recorded here, so recording one never changes those verdicts.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { existsSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

import type { SharedCoreGroup } from './manifest.ts';

import { isRecord } from './delivery-shape.ts';
import { dispatchedHash, hooksFolder, rawHash } from './dispatched.ts';
import { GIT_HOOKS } from './git-hooks.ts';
import { installedPath } from './lock.ts';

/** One delivered hook as git would dispatch it. */
export interface HookDispatch {
	/**
	 * sha256 of the raw bytes git would run, or null when it would run none: no file there, or one
	 * git may not execute.
	 */
	hash: null | string;
	/**
	 * Whether git runs exactly the bytes of the delivered copy in that target: the file at the
	 * group's installed path. Whether that copy still matches the owner is the sweep's question
	 * (DRIFT or BEHIND), not this one.
	 */
	identical: boolean;
}

/** One target: the folder git dispatches from (null where git could not say) and its hooks. */
export interface TargetDispatch {
	folder: null | string;
	hooks: Record<string, HookDispatch>;
}

/** Targets by directory, under one fleet root's key. */
export type DispatchSection = Record<string, TargetDispatch>;

function fileHash(path: string): null | string {
	return existsSync(path) && statSync(path).isFile() ? rawHash(path) : null;
}

/** Each git hook `group` delivers, by hook name, with its installed path in a target. */
export function deliveredHooks(group: SharedCoreGroup): Map<string, string> {
	const hooks = new Map<string, string>();
	for (const file of group.files) {
		const installed = installedPath(group, file);
		const name = posix.basename(installed);
		if ((GIT_HOOKS as readonly string[]).includes(name)) hooks.set(name, installed);
	}
	return hooks;
}

/** What git would run in `targetPath` for each hook in `hooks` (name to installed path). */
export function targetDispatch(targetPath: string, hooks: Map<string, string>): TargetDispatch {
	const folder = hooksFolder(targetPath);
	const read: Record<string, HookDispatch> = {};
	for (const [name, installed] of hooks) {
		const hash = folder === null ? null : dispatchedHash(join(folder, name));
		const delivered = fileHash(join(targetPath, installed));
		read[name] = { hash, identical: hash !== null && hash === delivered };
	}
	return { folder, hooks: read };
}

/** Groups and the targets each one reached, or was retired from. */
type Reach = { directories: string[]; group: SharedCoreGroup }[];

/** What a successful write hands the record of dispatch. */
export interface DispatchWrite {
	/** Narrowed with `--only` or `--group`: merge hook by hook, and drop no target. */
	narrowed: boolean;
	/** The hook groups the write delivered, and where. */
	reached: Reach;
	/** Each group the write retired, with the one target it retired it from. */
	retired: Reach;
}

/**
 * The dispatch a write records: every group it delivered with the targets it reached, and each
 * group it actually retired with the target it retired it from. `retired` is the lock plan's own
 * pairs, as the write applied them (retire.ts), never every `--only` name crossed with every
 * `--retire` group: a target where the retirement was refused, or that does not declare the group,
 * keeps its hooks recorded (Roger #84886).
 */
export function dispatchWrite(
	owned: { group: string; reached: string[] }[],
	byName: Map<string, SharedCoreGroup>,
	write: { groups: string[]; only?: Set<string>; retire: Set<string> },
	retired: { directory: string; group: string }[],
): DispatchWrite {
	const reach = (name: string, directories: string[]): Reach => {
		const group = byName.get(name);
		return group === undefined ? [] : [{ directories, group }];
	};
	return {
		narrowed: write.only !== undefined || write.groups.length > 0,
		reached: owned
			.filter((report) => !write.retire.has(report.group))
			.flatMap((report) => reach(report.group, report.reached)),
		retired: retired.flatMap(({ directory, group }) => reach(group, [directory])),
	};
}

/** The hooks each target loses to a retirement, by directory. */
export function retiredHooks(retired: Reach): Map<string, string[]> {
	const dropped = new Map<string, string[]>();
	for (const { directories, group } of retired) {
		const hooks = [...deliveredHooks(group).keys()];
		if (hooks.length === 0) continue;
		for (const directory of directories) {
			dropped.set(directory, [...(dropped.get(directory) ?? []), ...hooks]);
		}
	}
	return dropped;
}

/**
 * The dispatch of every target the given hook groups reached, each target's hooks from every
 * group that reached it. A group that delivers no hook adds nothing.
 */
export function dispatchOf(reached: Reach, fleetRoot: string): DispatchSection {
	const hooksByTarget = new Map<string, Map<string, string>>();
	for (const { directories, group } of reached) {
		const hooks = deliveredHooks(group);
		if (hooks.size === 0) continue;
		for (const directory of directories) {
			const known = hooksByTarget.get(directory) ?? new Map<string, string>();
			for (const [name, installed] of hooks) known.set(name, installed);
			hooksByTarget.set(directory, known);
		}
	}
	const section: DispatchSection = {};
	for (const [directory, hooks] of hooksByTarget) {
		section[directory] = targetDispatch(join(fleetRoot, directory), hooks);
	}
	return section;
}

/**
 * The section after a write. A write that was not narrowed replaces it, so the recorded set is the
 * delivered set and a target it no longer reaches is dropped. A narrowed write (`--only` or
 * `--group`) merges hook by hook: each hook it read replaces that hook, and every hook it did not
 * look at is kept, so a push-guards write leaves the same target's pre-commit recorded (Roger
 * #84767). A kept hook stays as it was last read; reconcile reads every hook live.
 *
 * Either way, a hook `dropped` names for a target is removed from it, and a target left with no
 * hook is removed: a group retired from a target stops being checked there, and the target's other
 * groups stay (Roger #84857). A hook this write read at that target, for a group it still
 * delivers there, is never dropped, so retiring one group cannot erase another's hook of the same
 * name (Morticia #84887).
 */
export function mergedSection(
	before: DispatchSection | undefined,
	reached: DispatchSection,
	narrowed: boolean,
	dropped: Map<string, string[]> = new Map(),
): DispatchSection {
	const merged: DispatchSection = narrowed ? { ...before } : { ...reached };
	if (narrowed) {
		for (const [directory, target] of Object.entries(reached)) {
			const kept =
				before !== undefined && Object.hasOwn(before, directory)
					? before[directory]
					: undefined;
			merged[directory] = {
				folder: target.folder,
				hooks: { ...kept?.hooks, ...target.hooks },
			};
		}
	}
	for (const [directory, hooks] of dropped) {
		const target = Object.hasOwn(merged, directory) ? merged[directory] : undefined;
		if (target === undefined) continue;
		const read = Object.hasOwn(reached, directory) ? reached[directory]?.hooks : undefined;
		const left = Object.fromEntries(
			Object.entries(target.hooks).filter(
				([name]) =>
					!hooks.includes(name) || (read !== undefined && Object.hasOwn(read, name)),
			),
		);
		if (Object.keys(left).length === 0) delete merged[directory];
		else merged[directory] = { folder: target.folder, hooks: left };
	}
	return merged;
}

function asHook(raw: unknown, where: string): HookDispatch {
	const hash = isRecord(raw) ? raw['hash'] : undefined;
	if (
		!isRecord(raw) ||
		typeof raw['identical'] !== 'boolean' ||
		(hash !== null && (typeof hash !== 'string' || !/^[0-9a-f]{64}$/u.test(hash)))
	) {
		throw new Error(`${where}: expected { hash: sha256 or null, identical: boolean }.`);
	}
	return { hash, identical: raw['identical'] };
}

/** One fleet root's dispatch section, checked in full as it is read. */
export function asDispatchSection(raw: unknown, where: string): DispatchSection {
	if (!isRecord(raw)) throw new Error(`${where}: dispatch must be an object.`);
	const section: DispatchSection = {};
	for (const [directory, target] of Object.entries(raw)) {
		const at = `${where}: dispatch for ${directory}`;
		const folder = isRecord(target) ? target['folder'] : undefined;
		if (
			!isRecord(target) ||
			!isRecord(target['hooks']) ||
			(folder !== null && typeof folder !== 'string')
		) {
			throw new Error(`${at}: expected { folder: string or null, hooks: object }.`);
		}
		const hooks: Record<string, HookDispatch> = {};
		for (const [name, hook] of Object.entries(target['hooks'])) {
			hooks[name] = asHook(hook, `${at}, hook ${name}`);
		}
		section[directory] = { folder, hooks };
	}
	return section;
}
