import { assertSafeAgentBaseUrl } from '../security/ssrfGuard.ts';

/** Liveness of an app address. `unknown` means no probe ran (no address was supplied). */
export type AppUrlStatus = 'live' | 'unknown' | 'unreachable';

const PROBE_TIMEOUT_MS = 3000;

type AppUrlFetcher = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Ask an app address whether it is answering. The orchestrator asks immediately before each
 * iteration's prompt is compiled, so a run that inherits a dead address is told so up front instead
 * of spending an iteration rediscovering it; the panel asks before a run starts, to decide whether
 * to start the project's app for it.
 *
 * Any HTTP response counts as live — a 404 or 500 still proves a server is listening, and the
 * probe is about reachability, not health. Only a transport failure or the timeout means
 * unreachable. Without an address there is nothing to assert, so the status stays `unknown`.
 */
export async function probeAppUrl(
	appUrl: string | undefined,
	fetchImpl: AppUrlFetcher = fetch,
): Promise<AppUrlStatus> {
	if (!appUrl) return 'unknown';
	try {
		assertSafeAgentBaseUrl(appUrl, 'Launch-context application');
		const response = await fetchImpl(appUrl, {
			redirect: 'manual',
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		await response.body?.cancel();
		return 'live';
	} catch {
		return 'unreachable';
	}
}
