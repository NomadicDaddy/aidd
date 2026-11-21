/**
 * One lifecycle operation at a time per project: a manual Start or Stop and a boot restart of the
 * same app never interleave (Roger #61784). A boot restart's re-check and its stop and start run
 * under one hold, so a manual operation either finished before the re-check, which then sees it, or
 * waits until the attempt is done; a failure write therefore belongs to the attempt that made it.
 * Operations on different projects still run side by side.
 */
const tails = new Map<string, Promise<void>>();

/**
 * Runs `fn` once every earlier operation on `projectPath` has settled, holding the project until
 * `fn` settles. Not re-entrant: code inside `fn` must use the held operations, not the locked ones.
 * @param projectPath The project's canonical path.
 * @param fn The operation to run while holding the project.
 * @returns What `fn` returns.
 */
export async function withProjectLock<T>(projectPath: string, fn: () => Promise<T>): Promise<T> {
	const previous = tails.get(projectPath) ?? Promise.resolve();
	let release = (): void => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = previous.then(() => held);
	tails.set(projectPath, tail);
	await previous;
	try {
		return await fn();
	} finally {
		release();
		if (tails.get(projectPath) === tail) tails.delete(projectPath);
	}
}
