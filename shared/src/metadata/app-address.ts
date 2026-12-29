import { isWildcardHostname } from '../network.ts';
import { declaredAppUrl, readAppDeclaration } from './app-declaration.ts';
import { gatherPorts } from './project-ports.ts';

/**
 * The address of a project's app: the port it declares in `.aidd/app.json`, else the frontend port
 * its configuration names. Null when neither gives one, or when the declaration is invalid: an
 * absent address is recoverable, a wrong one sends the agent to someone else's server.
 * @param projectDir Absolute path to the project.
 * @returns The app's address, or null.
 */
export async function projectAppUrl(projectDir: string): Promise<null | string> {
	const read = await readAppDeclaration(projectDir);
	if (read.kind === 'declared') return declaredAppUrl(read.declaration);
	if (read.kind === 'invalid') return null;
	const ports = await gatherPorts(projectDir).catch(() => null);
	return ports?.frontendPort ? `http://localhost:${ports.frontendPort}` : null;
}

/**
 * The URL of the aidd web panel for a run on aidd itself, whose app under test is the panel.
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
export function panelAppUrl(hostname: string, port: number): string {
	const connectHost = isWildcardHostname(hostname) ? '127.0.0.1' : hostname;
	return `http://${connectHost}:${port}`;
}
