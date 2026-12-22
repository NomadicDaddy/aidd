import { currentAuthToken } from '../../stores/authTokenStore.ts';

export type RuntimeAction = 'restart' | 'shutdown';

/**
 * How long the current panel may keep serving after a restart is requested. start:web rebuilds a
 * stale frontend before it stops this panel, and a build can run twice when its inputs change.
 */
const CURRENT_PANEL_STOP_TIMEOUT_MS = 300_000;
const RESTART_TARGET_TIMEOUT_MS = 25_000;
const RESTART_TARGET_POLL_MS = 500;
/** One health request; a hung one counts as no answer, so it cannot stall the waits above. */
const HEALTH_REQUEST_TIMEOUT_MS = 3_000;

const LOG_HINT = 'logs/start-web.log says why';

/**
 * What this origin's health route answered: a backend instance, a backend that refused this
 * page's token (a panel restarted with a new token, since the old one accepted it), or nothing.
 */
export type PanelAnswer = 'none' | 'unauthorized' | { instanceId: string };

export interface RestartWaitDeps {
	/**
	 * True when a health request to another origin is answered at all. It is sent `no-cors`, with
	 * no token, so it needs no preflight and the new panel's CORS settings cannot hide it.
	 */
	answers: (url: string) => Promise<boolean>;
	/** This origin's health, read with the token this page holds. */
	instance: () => Promise<PanelAnswer>;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
}

async function readOwnHealth(): Promise<PanelAnswer> {
	try {
		const token = currentAuthToken();
		const response = await fetch('/api/v1/health', {
			cache: 'no-store',
			headers: token ? { Authorization: `Bearer ${token}` } : {},
			signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
		});
		if (response.status === 401) return 'unauthorized';
		if (!response.ok) return 'none';
		const health = (await response.json()) as { instanceId?: unknown };
		return typeof health.instanceId === 'string' ? { instanceId: health.instanceId } : 'none';
	} catch {
		return 'none';
	}
}

export const browserRestartWaitDeps: RestartWaitDeps = {
	answers: async (url) => {
		try {
			await fetch(url, {
				cache: 'no-store',
				mode: 'no-cors',
				signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
			});
			// A cross-origin answer is opaque; that it arrived is what counts.
			return true;
		} catch {
			return false;
		}
	},
	instance: readOwnHealth,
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

/** Whether an answer comes from a backend other than the one with `before`'s instance id. */
function isOtherPanel(answer: PanelAnswer, before: string): boolean {
	if (answer === 'unauthorized') return true;
	return answer !== 'none' && answer.instanceId !== before;
}

/**
 * Same address: done when another backend answers here, however short the outage was. A 401 is
 * another backend too: the old one accepted this page's token, so the panel restarted with a new
 * one, and the reload asks for it.
 */
async function waitForNewInstance(before: string, deps: RestartWaitDeps): Promise<null | string> {
	// The last answer seen, kept in an array so the poll's assignments are visible here.
	const seen: PanelAnswer[] = [];
	const replaced = await pollUntil(
		async () => {
			const answer = await deps.instance();
			seen.push(answer);
			return isOtherPanel(answer, before);
		},
		CURRENT_PANEL_STOP_TIMEOUT_MS + RESTART_TARGET_TIMEOUT_MS,
		deps,
	);
	if (replaced) return null;
	if (seen.at(-1) === 'none') return `The panel stopped, but no new panel answered; ${LOG_HINT}.`;
	return `The panel did not restart; ${LOG_HINT}.`;
}

/** New address: the old instance must go from here, then the target must answer. */
async function waitForNewAddress(
	before: string,
	redirectUrl: string,
	deps: RestartWaitDeps,
): Promise<null | string> {
	const gone = await pollUntil(
		async () => {
			const answer = await deps.instance();
			return answer === 'none' || isOtherPanel(answer, before);
		},
		CURRENT_PANEL_STOP_TIMEOUT_MS,
		deps,
	);
	if (!gone) return `The panel did not restart; ${LOG_HINT}.`;
	const target = new URL('/api/v1/health', redirectUrl).toString();
	if (await pollUntil(() => deps.answers(target), RESTART_TARGET_TIMEOUT_MS, deps)) return null;
	return `The panel stopped, but nothing answered at ${new URL(redirectUrl).host}; ${LOG_HINT}.`;
}

/**
 * Requests a restart and waits for it to reach `redirectUrl`. start:web stops this panel only once
 * it has a frontend to serve, so this first waits for a different backend instance, then, when the
 * address changes, for the new address to answer. Resolves to null when the restart arrived, or to
 * what to tell the user: a refused build leaves this panel running as it was.
 */
export async function restartAndWait(
	redirectUrl: string,
	currentHref: string,
	requestRestart: () => Promise<void>,
	deps: RestartWaitDeps = browserRestartWaitDeps,
): Promise<null | string> {
	const before = await deps.instance();
	if (before === 'none') return 'The panel did not answer, so it was not restarted.';
	if (before === 'unauthorized') return 'The panel refused this page’s token; sign in again.';
	await requestRestart();
	if (new URL(redirectUrl).origin === new URL(currentHref).origin) {
		return waitForNewInstance(before.instanceId, deps);
	}
	return waitForNewAddress(before.instanceId, redirectUrl, deps);
}
