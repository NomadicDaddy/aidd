/**
 * One dashboard write to a project's `.aidd` records at a time: every service that edits a feature,
 * the roadmap, notes, the profile or an interview answer does its read, plan and write inside this
 * hold, milestone previews included, so none works from a file another is halfway through rewriting
 * (Roger #102364, plan r4). It follows the tail-chained pattern of appLauncher/projectLock.ts with
 * its own map, so it never waits on an app Start or Stop.
 *
 * Inside this process the queue alone keeps the order. Each turn also holds the project's metadata
 * write claim, which a finishing held run takes while it publishes its records, so neither
 * overwrites the other.
 *
 * Its boundary: a hand edit takes neither, and the claim doesn't keep out a run working in the
 * checkout; for a merge, the checkout lease taken inside it keeps out runs and every other lease
 * holder.
 */

import {
	MetadataWriteBusyError,
	withMetadataWriteClaim,
} from 'aidd-shared/metadata/metadata-write-claim';
import { resolve } from 'node:path';

import { HttpError } from '../errors.ts';

const tails = new Map<string, Promise<void>>();

async function claimed<T>(projectDir: string, fn: () => Promise<T>): Promise<T> {
	try {
		return await withMetadataWriteClaim(projectDir, fn);
	} catch (err) {
		if (err instanceof MetadataWriteBusyError) throw new HttpError(err.message, 409);
		throw err;
	}
}

/**
 * Runs `fn` once every earlier write to `projectDir` has settled, holding the project until `fn`
 * settles. A throw releases the hold like a return does. Not re-entrant.
 * @param projectDir The project's directory.
 * @param fn The read and write to run while holding the project.
 * @returns What `fn` returns.
 */
export async function withMetadataGuard<T>(projectDir: string, fn: () => Promise<T>): Promise<T> {
	const key = resolve(projectDir);
	const previous = tails.get(key) ?? Promise.resolve();
	let release = (): void => undefined;
	const held = new Promise<void>((done) => {
		release = done;
	});
	const tail = previous.then(() => held);
	tails.set(key, tail);
	await previous;
	try {
		return await claimed(key, fn);
	} finally {
		release();
		if (tails.get(key) === tail) tails.delete(key);
	}
}
