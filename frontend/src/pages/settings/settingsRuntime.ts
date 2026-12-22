import { toast } from 'sonner';

import { currentAuthToken } from '../../stores/authTokenStore.ts';

export type RuntimeAction = 'restart' | 'shutdown';

/**
 * How long the current panel may keep serving after a restart is requested. start:web rebuilds a
 * stale frontend before it stops this panel, and a build can run twice when its inputs change.
 */
const CURRENT_PANEL_STOP_TIMEOUT_MS = 300_000;
/**
 * How long a restart may take once the current panel stops answering, as scripts/start-web.ts
 * allows it: up to two waits of PORT_RELEASE_TIMEOUT_MS (30 s) for the old process to exit, one
 * of PORT_READY_TIMEOUT_MS (30 s) for the new backend, and a margin. Raise it with them.
 */
const RESTART_TARGET_TIMEOUT_MS = 100_000;
/** Unanswered requests in a row before the current panel counts as gone; one may be a busy panel. */
const GONE_AFTER_MISSES = 2;
const RESTART_TARGET_POLL_MS = 500;
/** One health request; a hung one counts as no answer, so it cannot stall the waits above. */
const HEALTH_REQUEST_TIMEOUT_MS = 3_000;

const LOG_HINT = 'logs/start-web.log says why';

/**
 * How a restart ended: `arrived` when a new backend answers, `unverified` when only an opaque
 * answer came from another address, `failed` with what to tell the user.
 */
export type RestartOutcome =
	| { kind: 'arrived' }
	| { kind: 'failed'; message: string }
	| { kind: 'unverified'; message: string };

const ARRIVED: RestartOutcome = { kind: 'arrived' };

function failed(what: string): RestartOutcome {
	return { kind: 'failed', message: `${what}; ${LOG_HINT}.` };
}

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
async function waitForNewInstance(before: string, deps: RestartWaitDeps): Promise<RestartOutcome> {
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
	if (replaced) return ARRIVED;
	if (seen.at(-1) === 'none')
		return failed('The panel stopped answering, but no new panel answered');
	return failed('The panel did not restart');
}

/** Whether the current panel has stopped answering here, or another backend has taken over. */
async function waitUntilCurrentGone(before: string, deps: RestartWaitDeps): Promise<boolean> {
	let misses = 0;
	return pollUntil(
		async () => {
			const answer = await deps.instance();
			misses = answer === 'none' ? misses + 1 : 0;
			return misses >= GONE_AFTER_MISSES || isOtherPanel(answer, before);
		},
		CURRENT_PANEL_STOP_TIMEOUT_MS,
		deps,
	);
}

/**
 * New address: the current panel must go from here, then the target must answer. That answer is
 * opaque: the new panel sends no CORS headers and refuses this origin, so nothing shows it is aidd
 * rather than another listener on that port. It is reported as unverified, never navigated to.
 */
async function waitForNewAddress(
	before: string,
	redirectUrl: string,
	deps: RestartWaitDeps,
): Promise<RestartOutcome> {
	if (!(await waitUntilCurrentGone(before, deps))) return failed('The panel did not restart');
	const host = new URL(redirectUrl).host;
	const target = new URL('/api/v1/health', redirectUrl).toString();
	if (await pollUntil(() => deps.answers(target), RESTART_TARGET_TIMEOUT_MS, deps)) {
		return {
			kind: 'unverified',
			message: `The panel stopped answering and something answers at ${host}, but this page cannot confirm it is the new panel. Open it to check; if it is not, ${LOG_HINT}.`,
		};
	}
	return failed(`The panel stopped answering, but nothing answered at ${host}`);
}

/**
 * Requests a restart and waits for it to reach `redirectUrl`. start:web stops this panel only once
 * it has a frontend to serve, so this first waits for a different backend instance, then, when the
 * address changes, for the new address to answer. `arrived` only when this origin shows a new
 * backend; a refused build leaves this panel running as it was.
 */
export async function restartAndWait(
	redirectUrl: string,
	currentHref: string,
	requestRestart: () => Promise<void>,
	deps: RestartWaitDeps = browserRestartWaitDeps,
): Promise<RestartOutcome> {
	const before = await deps.instance();
	if (before === 'none') {
		return { kind: 'failed', message: 'The panel did not answer, so it was not restarted.' };
	}
	if (before === 'unauthorized') {
		return { kind: 'failed', message: 'The panel refused this page’s token; sign in again.' };
	}
	await requestRestart();
	if (new URL(redirectUrl).origin === new URL(currentHref).origin) {
		return waitForNewInstance(before.instanceId, deps);
	}
	return waitForNewAddress(before.instanceId, redirectUrl, deps);
}

/** An unverified target is offered, not opened: the person decides whether it is their panel. */
export function showUnverifiedTarget(message: string, redirectUrl: string): void {
	toast.warning(message, {
		action: { label: 'Open', onClick: () => window.location.assign(redirectUrl) },
		duration: Number.POSITIVE_INFINITY,
	});
}
