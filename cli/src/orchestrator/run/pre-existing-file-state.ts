import { stat } from 'node:fs/promises';

import type { PreExistingFileState } from './types.ts';

function statMatches(
	known: PreExistingFileState | undefined,
	size: number,
	mtimeMs: number,
): boolean {
	return (
		known !== undefined &&
		known !== 'missing' &&
		known.size === size &&
		known.mtimeMs === mtimeMs
	);
}

async function hashedState(
	path: string,
	info: { mtimeMs: number; size: number },
): Promise<Exclude<PreExistingFileState, 'missing'>> {
	const bytes = await Bun.file(path).arrayBuffer();
	const hash = Bun.SHA256.hash(new Uint8Array(bytes), 'hex');
	return { hash, mtimeMs: info.mtimeMs, size: info.size };
}

/**
 * A watched path's state now. This runs twice per tool call in the awaited event loop, so a file is
 * only read when its size or write time moved. The cost: a replacement that keeps both, as cp -p of
 * a same-sized file would, goes unseen until something else changes them.
 * @param path The file.
 * @param known Its state when last read.
 * @returns Its state, or undefined when that can't be told.
 */
export async function readFileState(
	path: string,
	known?: PreExistingFileState,
): Promise<PreExistingFileState | undefined> {
	try {
		const info = await stat(path);
		if (!info.isFile()) return undefined;
		if (statMatches(known, info.size, info.mtimeMs)) return known;
		const state = await hashedState(path, info);
		// Written while it was being read: the new content would be kept under the old write time, and
		// the next check would call it rewritten with the same content. One more read settles that.
		const after = await stat(path);
		return statMatches(state, after.size, after.mtimeMs)
			? state
			: await hashedState(path, after);
	} catch (err) {
		// Gone is a finding. Anything else, such as a lock on Windows, says nothing about the file.
		return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : undefined;
	}
}
