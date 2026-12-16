/**
 * Whether a dead run's iteration evidence already has a copy in the project's `.aidd/iterations`.
 * Finalization (persistRunEvidence in cli/src/orchestrator/run/worktree-evidence.ts) copies each
 * numeric stem's `NNN.log`, with its `NNN.json` when there is one, onto a fresh canonical stem. So a
 * run's stem is persisted only when one canonical stem holds the same log and the same json (or,
 * like it, none): two files matching separately don't prove they were persisted as a pair.
 */
import { metadataPath } from 'aidd-shared/metadata/paths';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { KEPT_UNCHECKED } from './worktreeReapChecks.ts';

export const KEPT_UNPERSISTED =
	"its iteration evidence has no copy in the project's .aidd/iterations";

/** The stem contract persistRunEvidence copies by. */
const ITERATION_FILE = /^(\d+)\.(json|log)$/;

/** One stem's files, as digests of their bytes. */
interface StemDigests {
	json?: string;
	log?: string;
}

function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Each numeric stem's file digests in an iterations folder.
 * @param dir - The folder.
 * @returns The digests by stem: empty when the folder doesn't exist, null when it can't be read.
 */
async function stemDigests(dir: string): Promise<Map<number, StemDigests> | null> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ENOENT' ? new Map() : null;
	}
	const stems = new Map<number, StemDigests>();
	try {
		for (const name of names) {
			const match = ITERATION_FILE.exec(name);
			if (!match) continue;
			const stem = stems.get(Number(match[1])) ?? {};
			stem[match[2] as keyof StemDigests] = sha256(await readFile(join(dir, name)));
			stems.set(Number(match[1]), stem);
		}
	} catch {
		return null;
	}
	return stems;
}

const pairKey = (stem: StemDigests): string => `${stem.log ?? ''}:${stem.json ?? ''}`;

/**
 * Whether every iteration stem in the checkout has a canonical stem with the same log and json.
 * A stem with a json and no log was never copied, so it counts as not persisted.
 * @param projectPath - The project's canonical checkout.
 * @param worktreePath - The run's worktree.
 * @returns Null when every stem has its copy, else why the worktree is kept.
 */
export async function unpersistedEvidence(
	projectPath: string,
	worktreePath: string,
): Promise<null | string> {
	const run = await stemDigests(metadataPath(worktreePath, 'iterations'));
	if (run === null) return KEPT_UNCHECKED;
	if (run.size === 0) return null;
	const canonical = await stemDigests(metadataPath(projectPath, 'iterations'));
	if (canonical === null) return KEPT_UNCHECKED;
	const persisted = new Set([...canonical.values()].filter((s) => s.log).map(pairKey));
	const allCopied = [...run.values()].every(
		(s) => s.log !== undefined && persisted.has(pairKey(s)),
	);
	return allCopied ? null : KEPT_UNPERSISTED;
}
