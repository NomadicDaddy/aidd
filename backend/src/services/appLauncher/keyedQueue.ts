/**
 * Runs async work one item at a time per key; different keys run side by side. A failed item does
 * not stop the ones queued behind it.
 */
export class KeyedQueue {
	private readonly tails = new Map<string, Promise<unknown>>();

	/**
	 * Run `work` once every earlier item for `key` has settled.
	 * @param key The key to queue under.
	 * @param work The item to run.
	 * @returns What `work` returns.
	 */
	async run<T>(key: string, work: () => Promise<T>): Promise<T> {
		const previous = this.tails.get(key) ?? Promise.resolve();
		const next = previous.then(work, work);
		const settled = next.catch(() => undefined);
		this.tails.set(key, settled);
		try {
			return await next;
		} finally {
			if (this.tails.get(key) === settled) this.tails.delete(key);
		}
	}
}
