export type RuntimeAction = 'restart' | 'shutdown';

/**
 * How long the current panel may keep serving after a restart is requested. start:web rebuilds a
 * stale frontend before it stops this panel, and a build can run twice when its inputs change.
 */
const CURRENT_PANEL_STOP_TIMEOUT_MS = 300_000;
const RESTART_TARGET_TIMEOUT_MS = 25_000;
const RESTART_TARGET_POLL_MS = 500;

export interface RestartWaitDeps {
	/** True when a health request to `url` is answered. */
	answers: (url: string, crossOrigin: boolean) => Promise<boolean>;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
}

const browserDeps: RestartWaitDeps = {
	answers: async (url, crossOrigin) => {
		try {
			const response = await fetch(url, {
				cache: 'no-store',
				mode: crossOrigin ? 'no-cors' : 'same-origin',
			});
			// A cross-origin answer is opaque; that it arrived is what counts.
			return crossOrigin || response.ok;
		} catch {
			return false;
		}
	},
	now: () => Date.now(),
	sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
};

async function pollUntil(
	check: () => Promise<boolean>,
	timeoutMs: number,
	deps: RestartWaitDeps,
): Promise<boolean> {
	const deadline = deps.now() + timeoutMs;
	while (deps.now() < deadline) {
		if (await check()) return true;
		await deps.sleep(RESTART_TARGET_POLL_MS);
	}
	return false;
}

/**
 * Waits for a requested restart to reach `redirectUrl`: first for this panel to stop, which it
 * does only once start:web has a frontend to serve, then for the new address to answer. False when
 * this panel never stopped, as when start:web refused a failed frontend build; the panel then
 * keeps running as it was.
 */
export async function waitForRestartTarget(
	redirectUrl: string,
	currentHref: string,
	deps: RestartWaitDeps = browserDeps,
): Promise<boolean> {
	const currentHealth = new URL('/api/v1/health', currentHref).toString();
	const targetHealth = new URL('/api/v1/health', redirectUrl);
	const stopped = await pollUntil(
		async () => !(await deps.answers(currentHealth, false)),
		CURRENT_PANEL_STOP_TIMEOUT_MS,
		deps,
	);
	if (!stopped) return false;
	const crossOrigin = targetHealth.origin !== new URL(currentHref).origin;
	await pollUntil(
		() => deps.answers(targetHealth.toString(), crossOrigin),
		RESTART_TARGET_TIMEOUT_MS,
		deps,
	);
	return true;
}
