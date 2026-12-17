/**
 * One dashboard milestone operation at a time per project: create, update, delete, reassign and
 * merge each read the roadmap, plan and write inside this hold, previews included, so no operation
 * plans from a roadmap another is halfway through rewriting (Roger #102364, plan r4). It follows the
 * tail-chained pattern of appLauncher/projectLock.ts with its own map, so it never waits on an app
 * Start or Stop.
 *
 * Its boundary: it serializes this backend process's milestone operations only. It doesn't exclude
 * the CLI, a second panel process or a hand edit; for a merge, the checkout lease taken inside it
 * keeps out runs and every other lease holder.
 */
const tails = new Map<string, Promise<void>>();

/**
 * Runs `fn` once every earlier milestone operation on `projectDir` has settled, holding the project
 * until `fn` settles. A throw releases the hold like a return does. Not re-entrant.
 * @param projectDir The project's directory, as its store resolves it.
 * @param fn The operation to run while holding the project.
 * @returns What `fn` returns.
 */
export async function withMilestoneGuard<T>(projectDir: string, fn: () => Promise<T>): Promise<T> {
	const previous = tails.get(projectDir) ?? Promise.resolve();
	let release = (): void => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = previous.then(() => held);
	tails.set(projectDir, tail);
	await previous;
	try {
		return await fn();
	} finally {
		release();
		if (tails.get(projectDir) === tail) tails.delete(projectDir);
	}
}
