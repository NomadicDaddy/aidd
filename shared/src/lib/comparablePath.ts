import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/** A path as git lists it and as it compares: resolved, real where it exists, forward slashes,
 * and lower-cased on Windows. */
export function comparablePath(path: string): string {
	let real = resolve(path);
	try {
		real = realpathSync.native(real);
	} catch {
		// A directory that is already gone compares by its resolved path.
	}
	const slashed = real.replaceAll('\\', '/').replace(/\/+$/, '');
	return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}
