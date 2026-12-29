import type { CopyLedger } from 'aidd-shared/git/shared-copy-list';

import { isInMetadataFolder } from 'aidd-shared/git/exclude-block';
import { physical } from 'aidd-shared/git/owned-git-file';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';

import type { RepoLayout } from './staged-reference-git.ts';

import {
	type CopyGround,
	hashesAt,
	setHashes,
	standingAt,
	writeLedger,
} from './shared-copy-ledger.ts';
import { editManagedBlock } from './staged-reference-exclude.ts';
import { personCheckouts, trackedPaths, visibleTargets } from './staged-reference-git.ts';

// Which shared copies git would show, and the lines in the managed exclude block that hide them.

export interface SharedCopy {
	bytes: Uint8Array;
	mode: number;
}

export interface Placement {
	/** Paths that keep or get a copy of aidd's. */
	accepted: Set<string>;
	ground: CopyGround;
	ledger: CopyLedger;
	/** Why nothing was copied, by the path that stands in the way. */
	skipped: Map<string, string>;
	wanted: Map<string, SharedCopy>;
	/** Paths whose line leaves the block, together with aidd's own copies there. */
	withdrawn: Set<string>;
}

/** Refuses the paths a rule of the project shows, and those a line would hide from a person. */
export async function checkVisibility(placement: Placement): Promise<void> {
	const { accepted, ground, ledger, skipped } = placement;
	if (ground.layout === undefined) return;
	const byLine = new Set([...accepted].filter((path) => ledger.lines.includes(path)));
	for (const { path, rule } of await visibleTargets(ground.layout.root, [...accepted])) {
		if (rule === '') byLine.add(path);
		else refuse(placement, path, `the rule ${rule} shows it to git`);
	}
	const lines = [...byLine].filter((path) => accepted.has(path));
	for (const [path, checkout] of await claimedElsewhere(placement, lines)) {
		refuse(
			placement,
			path,
			`${checkout} holds another file at that path, which the line in info/exclude would hide`,
		);
	}
	ledger.lines = [...new Set([...ledger.lines, ...lines.filter((path) => !skipped.has(path))])];
}

function refuse({ accepted, skipped, withdrawn }: Placement, path: string, reason: string): void {
	accepted.delete(path);
	withdrawn.add(path);
	skipped.set(path, reason);
}

/** Paths at which another checkout of the repository holds an untracked file of a person's. */
async function claimedElsewhere(
	{ ground, ledger }: Placement,
	paths: string[],
): Promise<Map<string, string>> {
	const claims = new Map<string, string>();
	if (ground.layout === undefined || paths.length === 0) return claims;
	for (const root of await personCheckouts(ground.layout.root)) {
		const checkout = physical(root);
		if (checkout === null || checkout === ground.checkout) continue;
		for (const path of await untrackedOfAPerson(ledger, checkout, paths)) {
			claims.set(path, checkout);
		}
	}
	return claims;
}

async function untrackedOfAPerson(
	ledger: CopyLedger,
	checkout: string,
	paths: string[],
): Promise<string[]> {
	const theirs = paths.filter((path) => {
		const standing = standingAt(checkout, path, hashesAt(ledger, checkout, path));
		return standing.kind === 'theirs' && standing.at === path;
	});
	if (theirs.length === 0) return [];
	const tracked = await trackedPaths(checkout, theirs);
	return theirs.filter((path) => !tracked.has(path));
}

/** Brings the managed block in line with the ledger, the copies it no longer hides removed first. */
export async function settleBlock(placement: Placement): Promise<void> {
	const { accepted, ground, ledger, withdrawn } = placement;
	// A path that no line hides is ignored in the other checkouts by a rule of the project's own.
	for (const path of withdrawn) {
		await removeOwnCopies(placement, path, ledger.lines.includes(path));
	}
	if (ground.layout === undefined) return;
	const add = [...accepted].filter((path) => ledger.lines.includes(path));
	// A line the list doesn't name, as after the list was lost, still hides a person's file. Below .aidd
	// it may be a staged reference's, so it stays there.
	const remove = [...withdrawn].filter(
		(path) => ledger.lines.includes(path) || !isInMetadataFolder(path),
	);
	await writeLedger(ground, ledger);
	try {
		await editManagedBlock(ground.layout, { add, remove });
	} catch (err) {
		await goWithoutLines(placement, ground.layout, { add, err, remove });
		return;
	}
	dropLines(ledger, remove);
	await refuseStillShown(placement, ground.layout, add);
}

/** The block can't be written: what it hides already stays, and the rest isn't copied. */
async function goWithoutLines(
	{ accepted, ledger, skipped }: Placement,
	layout: RepoLayout,
	{ add, err, remove }: { add: string[]; err: unknown; remove: string[] },
): Promise<void> {
	const shown = (await visibleTargets(layout.root, add)).map(({ path }) => path);
	for (const path of shown) accepted.delete(path);
	dropLines(ledger, shown);
	const names = [...shown, ...remove].join(', ');
	if (names !== '') skipped.set(names, messageOf(err));
}

async function refuseStillShown(
	placement: Placement,
	layout: RepoLayout,
	added: string[],
): Promise<void> {
	const shown = (await visibleTargets(layout.root, added)).map(({ path }) => path);
	for (const path of shown) {
		refuse(placement, path, "its line in info/exclude doesn't hide it");
		await removeOwnCopies(placement, path, true);
	}
	await editManagedBlock(layout, { remove: shown });
	dropLines(placement.ledger, shown);
}

function dropLines(ledger: CopyLedger, paths: string[]): void {
	ledger.lines = ledger.lines.filter((path) => !paths.includes(path));
}

/** Removes aidd's own unchanged copy at a path, here or in every checkout; anything else stays. */
async function removeOwnCopies(
	{ ground, ledger }: Placement,
	path: string,
	everywhere: boolean,
): Promise<void> {
	for (const copy of ledger.copies.filter((entry) => entry.path === path)) {
		if (!everywhere && copy.checkout !== ground.checkout) continue;
		if (standingAt(copy.checkout, path, copy.sha256).kind === 'own') {
			// A folder that is no checkout anymore has no status to keep clean, so its file stays.
			const tracked = await trackedPaths(copy.checkout, [path]).catch(() => undefined);
			if (tracked?.has(path) === false) await unlink(join(copy.checkout, path));
		}
		setHashes(ledger, copy.checkout, path, []);
	}
}

export function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
