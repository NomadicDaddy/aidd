// A worktree run's iteration files: copying them into the canonical `.aidd/iterations`, and for a
// held worktree proving, before a later step clears them, that every one was copied.

import type { HeldIterationFile } from 'aidd-shared/runs/held-pin';

import { metadataPath } from 'aidd-shared/metadata/paths';
import { sha256OrAbsent } from 'aidd-shared/metadata/records/snapshot';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const iterationFilePattern = /^(\d+)\.(json|log)$/;

function iterationStem(index: number): string {
	return String(index).padStart(3, '0');
}

async function nextCanonicalIndex(iterationsDir: string): Promise<number> {
	let entries: string[];
	try {
		entries = await readdir(iterationsDir);
	} catch {
		return 1;
	}
	const indexes = entries
		.map((entry) => entry.match(/^(\d+)\.log$/)?.[1])
		.filter((value): value is string => value !== undefined)
		.map(Number)
		.filter(Number.isInteger);
	return indexes.length === 0 ? 1 : Math.max(...indexes) + 1;
}

// Exclusive-create (`wx`) makes index allocation atomic across concurrent runs finalizing into
// the same canonical store: the loser of a stem race just advances to the next free slot.
async function allocateIterationSlot(
	iterationsDir: string,
	startIndex: number,
	log: Uint8Array,
): Promise<number> {
	for (let index = startIndex; ; index++) {
		try {
			await writeFile(join(iterationsDir, `${iterationStem(index)}.log`), log, {
				flag: 'wx',
			});
			return index;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
		}
	}
}

/** The worktree's iteration files an evidence copy takes, by ordinal: each log, with its record.
 * A record with no log is not copied. */
async function iterationSlots(sourceDir: string): Promise<{ json?: string; log: string }[]> {
	let entries: string[];
	try {
		entries = await readdir(sourceDir);
	} catch {
		return [];
	}
	const stems = new Map<number, { json?: string; log?: string }>();
	for (const entry of entries) {
		const match = entry.match(iterationFilePattern);
		if (!match) continue;
		const slot = stems.get(Number(match[1])) ?? {};
		slot[match[2] as 'json' | 'log'] = entry;
		stems.set(Number(match[1]), slot);
	}
	return [...stems.keys()]
		.sort((a, b) => a - b)
		.flatMap((stem) => {
			const { json, log } = stems.get(stem) ?? {};
			if (log === undefined) return [];
			return [json === undefined ? { log } : { json, log }];
		});
}

/** The names of the iteration files `persistRunEvidence` copies from this worktree. */
async function copiedIterationFiles(worktreeDir: string): Promise<string[]> {
	const slots = await iterationSlots(metadataPath(worktreeDir, 'iterations'));
	return slots.flatMap(({ json, log }) => (json === undefined ? [log] : [log, json]));
}

/** Copy the worktree's run-local iteration files (001.log/json, 002.…) into the canonical
 * `.aidd/iterations`, renumbering onto fresh canonical indices so the `NNN.log` naming contract
 * holds. The structured records keep their run-local `iteration` ordinal and `runId`, which tie
 * each file back to its run regardless of the canonical filename. Returns files copied. */
export async function persistRunEvidence(projectDir: string, worktreeDir: string): Promise<number> {
	const sourceDir = metadataPath(worktreeDir, 'iterations');
	const slots = await iterationSlots(sourceDir);
	if (slots.length === 0) return 0;
	const targetDir = metadataPath(projectDir, 'iterations');
	await mkdir(targetDir, { recursive: true });
	let nextIndex = await nextCanonicalIndex(targetDir);
	let copied = 0;
	for (const slot of slots) {
		const log = await readFile(join(sourceDir, slot.log));
		nextIndex = await allocateIterationSlot(targetDir, nextIndex, log);
		copied++;
		if (slot.json !== undefined) {
			await writeFile(
				join(targetDir, `${iterationStem(nextIndex)}.json`),
				await readFile(join(sourceDir, slot.json)),
			);
			copied++;
		}
		nextIndex++;
	}
	return copied;
}

function iterationPath(worktreeDir: string, name: string): string {
	return join(metadataPath(worktreeDir, 'iterations'), name);
}

async function hashIteration(worktreeDir: string, name: string): Promise<string> {
	return sha256OrAbsent(await readFile(iterationPath(worktreeDir, name)));
}

/** What a hold's pin records of the iteration files its last evidence copy took. */
export async function copiedIterations(worktreeDir: string): Promise<HeldIterationFile[]> {
	const files: HeldIterationFile[] = [];
	for (const name of await copiedIterationFiles(worktreeDir))
		files.push({ name, sha256: await hashIteration(worktreeDir, name) });
	return files;
}

async function iterationNames(worktreeDir: string): Promise<string[]> {
	try {
		return await readdir(metadataPath(worktreeDir, 'iterations'));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw err;
	}
}

/** The names in the worktree's iterations folder that no evidence copy took as they are now. */
export async function uncopiedIterations(
	worktreeDir: string,
	copied: readonly HeldIterationFile[],
): Promise<string[]> {
	const known = new Map(copied.map(({ name, sha256 }) => [name, sha256]));
	const uncopied: string[] = [];
	for (const name of await iterationNames(worktreeDir)) {
		const sha256 = known.get(name);
		if (sha256 === undefined || sha256 !== (await hashIteration(worktreeDir, name)))
			uncopied.push(name);
	}
	return uncopied;
}

/** Remove the iteration files a hold's pin records. Only after `uncopiedIterations` found none. */
export async function clearIterations(
	worktreeDir: string,
	copied: readonly HeldIterationFile[],
): Promise<void> {
	for (const { name } of copied) await rm(iterationPath(worktreeDir, name), { force: true });
}
