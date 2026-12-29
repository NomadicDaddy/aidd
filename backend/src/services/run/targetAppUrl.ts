import { isWildcardHostname } from 'aidd-shared';
import { projectAppUrl } from 'aidd-shared/metadata/app-address';

/**
 * The URL of the aidd web panel for a dogfood run — the panel that launched the run is itself the
 * app under test.
 *
 * `hostname` is the server's *bind* host, which is a wildcard (0.0.0.0 / ::) when the panel listens
 * on all interfaces. A wildcard is a valid listen address but not a valid *connect* address: handing
 * the agent `http://0.0.0.0:3210` makes agent-browser fail with net::ERR_ADDRESS_INVALID, so the
 * UI feature parks for manual verification for no reason. Resolve a wildcard bind to loopback so the
 * address the agent receives is actually reachable.
 *
 * @param hostname The server's configured bind host.
 * @param port The panel's listen port.
 * @returns A connectable `http://host:port` address.
 */
export function resolveDogfoodAppUrl(hostname: string, port: number): string {
	const connectHost = isWildcardHostname(hostname) ? '127.0.0.1' : hostname;
	return `http://${connectHost}:${port}`;
}

/**
 * The URL of the application under test for a non-dogfood run.
 *
 * Without this the prompt tells the agent nothing about where the app lives, and the agent guesses
 * framework defaults — real runs burned their verification budget probing localhost:3000 and :5173
 * while the project's own config declared 3330. The project's `.aidd/app.json` decides, then the
 * frontend port its configuration names; a run started from a terminal looks in the same places.
 *
 * @param projectDir Absolute path to the target project.
 * @returns The app's address, or null when the project gives no usable one.
 */
export async function resolveTargetAppUrl(projectDir: string): Promise<null | string> {
	return await projectAppUrl(projectDir);
}
