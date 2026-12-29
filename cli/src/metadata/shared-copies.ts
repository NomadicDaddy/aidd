import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { CopyGround } from './shared-copy-ledger.ts';

import { retryWhileLocked } from './scaffoldCommon.ts';
import {
	copyGround,
	hashesAt,
	readLedger,
	setHashes,
	sha256Of,
	standingAt,
	writeLedger,
} from './shared-copy-ledger.ts';
import {
	checkVisibility,
	messageOf,
	type Placement,
	settleBlock,
	type SharedCopy,
} from './shared-copy-visibility.ts';
import { acquireLock, checkOwnInfoDir } from './staged-reference-exclude.ts';
import { trackedPaths } from './staged-reference-git.ts';

// Putting the configured shared files into a project so that they never show up as changes there.
// aidd writes only where nothing stands, or over its own copy that nobody has changed since, and it
// names each copy in the managed exclude block before it writes it. Whatever else stands at the path
// is a person's: it is neither overwritten nor hidden. One exclude file serves every worktree of a
// repository, so a line that would hide a person's file in any of them has to go, and with it aidd's
// own copies at that path, which would show up as changes without it.
//
// The order keeps a run that dies part-way harmless: the ledger names a line before the block gets
// it and loses it only after the block did, and it holds a new hash before the file is written.

const THEIRS =
	"what stands there isn't aidd's own unchanged copy, so it is left as it is. Remove it if aidd should copy the shared file again";

/**
 * Copies `copies`, named by project-relative path, and looks after the copies earlier runs made.
 * Never throws: a run goes on without a copy it can't place, and says so.
 */
export async function placeSharedCopies(
	projectDir: string,
	copies: Map<string, SharedCopy>,
	allowsTarget: (relativeTarget: string) => boolean,
): Promise<void> {
	try {
		const ground = await copyGround(projectDir);
		if (copies.size === 0 && !existsSync(ground.ledgerFile)) return;
		if (ground.layout !== undefined) await checkOwnInfoDir(ground.layout);
		const release = await acquireLock(ground.lockFile);
		try {
			await placeUnderLock(ground, copies, allowsTarget);
		} finally {
			await release();
		}
	} catch (err) {
		const names = [...copies.keys()].join(', ') || 'none configured';
		console.warn(`Warning: shared files were not copied (${names}): ${messageOf(err)}`);
	}
}

async function placeUnderLock(
	ground: CopyGround,
	copies: Map<string, SharedCopy>,
	allowsTarget: (relativeTarget: string) => boolean,
): Promise<void> {
	const placement: Placement = {
		accepted: new Set(),
		ground,
		ledger: await readLedger(ground),
		skipped: new Map(),
		wanted: new Map([...copies].map(([path, copy]) => [`${ground.prefix}${path}`, copy])),
		withdrawn: new Set(),
	};
	await sortPaths(placement, pathsToSettle(placement, allowsTarget));
	await checkVisibility(placement);
	await settleBlock(placement);
	await writeCopies(placement);
	for (const [path, reason] of placement.skipped) {
		console.warn(`Warning: shared file not copied to ${path}: ${reason}.`);
	}
}

/** The wanted paths, plus this project's earlier copies and lines no copy accounts for any more. */
function pathsToSettle(
	{ ground, ledger, wanted }: Placement,
	allowsTarget: (relativeTarget: string) => boolean,
): string[] {
	const here = ledger.copies.filter((copy) => copy.checkout === ground.checkout);
	const held = new Set(ledger.copies.map((copy) => copy.path));
	const orphans = ledger.lines.filter((path) => !held.has(path));
	const earlier = [...here.map((copy) => copy.path), ...orphans].filter(
		(path) => path.startsWith(ground.prefix) && allowsTarget(path.slice(ground.prefix.length)),
	);
	return [...new Set([...wanted.keys(), ...earlier])];
}

/** Sorts out the paths the project tracks and those where a person's file stands. */
async function sortPaths(placement: Placement, paths: string[]): Promise<void> {
	const { layout } = placement.ground;
	const tracked =
		layout === undefined ? new Set<string>() : await trackedPaths(layout.root, paths);
	for (const path of paths) {
		if (tracked.has(path)) {
			forgetHere(placement, path);
			if (placement.wanted.has(path)) {
				console.log(`[shared-files] ${path} is tracked by the repository; left as it is`);
			}
		} else sortUntracked(placement, path);
	}
}

function sortUntracked(placement: Placement, path: string): void {
	const { accepted, ground, ledger, wanted } = placement;
	const hashes = hashesAt(ledger, ground.checkout, path);
	const standing = standingAt(ground.checkout, path, hashes);
	if (standing.kind === 'theirs') {
		leaveTheirs(placement, path, standing.at, hashes.length > 0);
	} else if (standing.kind === 'own' || wanted.has(path)) accepted.add(path);
	else forgetHere(placement, path);
}

/** Leaves what a person has at `at`, the path itself or a file or link where a folder is needed. */
function leaveTheirs(placement: Placement, path: string, at: string, wasOurs: boolean): void {
	if (wasOurs || placement.wanted.has(path)) placement.skipped.set(at, THEIRS);
	if (at === path) placement.withdrawn.add(path);
	else forgetHere(placement, path);
}

/** Drops this checkout's copy, and the line too unless another checkout's copy still needs it. */
function forgetHere({ ground, ledger, withdrawn }: Placement, path: string): void {
	setHashes(ledger, ground.checkout, path, []);
	if (!ledger.copies.some((copy) => copy.path === path)) withdrawn.add(path);
}

async function writeCopies({
	accepted,
	ground,
	ledger,
	skipped,
	wanted,
}: Placement): Promise<void> {
	const { checkout } = ground;
	const copies = [...wanted].filter(([path]) => accepted.has(path));
	const before = new Map(copies.map(([path]) => [path, hashesAt(ledger, checkout, path)]));
	for (const [path, copy] of copies) {
		const hashes = [...new Set([...(before.get(path) ?? []), sha256Of(copy.bytes)])];
		setHashes(ledger, checkout, path, hashes);
	}
	await writeLedger(ground, ledger);
	for (const [path, copy] of copies) {
		const earlier = before.get(path) ?? [];
		try {
			await writeCopy(checkout, path, copy, earlier);
			setHashes(ledger, checkout, path, [sha256Of(copy.bytes)]);
		} catch (err) {
			skipped.set(path, messageOf(err));
			if (standingAt(checkout, path, earlier).kind !== 'own') {
				setHashes(ledger, checkout, path, []);
			}
		}
	}
	await writeLedger(ground, ledger);
}

/** Writes one copy, creating the file only where nothing stands at that moment. */
async function writeCopy(
	checkout: string,
	path: string,
	{ bytes, mode }: SharedCopy,
	earlier: string[],
): Promise<void> {
	const hash = sha256Of(bytes);
	const target = join(checkout, path);
	const standing = standingAt(checkout, path, earlier);
	if (standing.kind === 'theirs') throw new Error('another file was put there meanwhile');
	if (standing.kind === 'own' && standingAt(checkout, path, [hash]).kind === 'own') return;
	const flag = standing.kind === 'absent' ? 'wx' : 'w';
	await mkdir(dirname(target), { recursive: true });
	await retryWhileLocked(() => writeFile(target, bytes, { flag, mode }));
}
