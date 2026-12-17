import { rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// After deleting a written-back file, drop now-empty ancestor directories (up to the metadata
// root) so a deleted feature's directory does not linger. rmdir refuses non-empty directories,
// which is exactly the stop condition.
export async function pruneEmptyParents(targetRoot: string, rel: string): Promise<void> {
	for (let dir = dirname(rel); dir !== '.' && dir !== ''; dir = dirname(dir)) {
		try {
			await rmdir(join(targetRoot, dir));
		} catch {
			return;
		}
	}
}
