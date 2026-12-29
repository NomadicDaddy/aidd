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
