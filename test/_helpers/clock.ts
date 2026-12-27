/** Waits until the clock shows a later millisecond, so what follows is dated after what came before. */
export async function nextMillisecond(): Promise<void> {
	const before = Date.now();
	while (Date.now() === before) await Bun.sleep(1);
}
