import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type AppDeclaration } from '../../shared/src/metadata/app-declaration.ts';
import { testTempDir } from './temp.ts';

/** Marks a request as the test's own, so the server can tell aidd's probe from it. */
export const ownRequest = { headers: { 'x-test': '1' } };

/**
 * A server that answers with a note from its data folder, on loopback, and at `/probes` with how many
 * requests for the note were not the test's own.
 */
const SERVER = `const flag = (name) => process.argv[process.argv.indexOf(name) + 1];
let probes = 0;
Bun.serve({
	fetch: async (request) => {
		if (request.url.endsWith('/probes')) return new Response(String(probes));
		if (!request.headers.has('x-test')) probes++;
		return new Response(await Bun.file(flag('--library') + '/note.md').text());
	},
	hostname: '127.0.0.1',
	port: Number(flag('--port')),
});
`;

/** A port nothing listens on when asked. */
export function freePort(): number {
	const server = Bun.serve({ fetch: () => new Response(''), hostname: '127.0.0.1', port: 0 });
	const port = server.port ?? 0;
	server.stop(true);
	return port;
}

/** Wait until aidd has seen the server at `url` answer. */
export async function probedByAidd(url: string): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if ((await (await fetch(`${url}/probes`)).text()) !== '0') {
			// The probe was counted before its answer reached aidd.
			await Bun.sleep(300);
			return;
		}
		await Bun.sleep(100);
	}
	throw new Error(`aidd never probed ${url}`);
}

export function appDeclaration(overrides: Partial<AppDeclaration> = {}): AppDeclaration {
	const port = overrides.port ?? 47_000;
	return {
		command: ['bun', 'server.ts', '--port', String(port)],
		dataArguments: ['--library', '{dataDir}'],
		fixture: 'fixtures/library',
		port,
		...overrides,
	};
}

function git(dir: string, args: string[]): void {
	const result = Bun.spawnSync(['git', '-C', dir, ...args], { windowsHide: true });
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

/**
 * A temp project whose app reads a data folder, with a committed fixture and an untracked file
 * beside it. `declaration` is written to `.aidd/app.json` as given; null declares nothing.
 */
export async function declaredAppProject(declaration: unknown): Promise<string> {
	const projectDir = await testTempDir('aidd-declared-app-');
	await mkdir(join(projectDir, '.aidd'), { recursive: true });
	await mkdir(join(projectDir, 'fixtures', 'library'), { recursive: true });
	await writeFile(join(projectDir, 'server.ts'), SERVER);
	await writeFile(join(projectDir, 'fixtures', 'library', 'note.md'), 'synthetic note');
	git(projectDir, ['init', '--quiet']);
	git(projectDir, ['add', 'server.ts', 'fixtures']);
	await writeFile(join(projectDir, 'fixtures', 'library', 'private.md'), 'untracked');
	if (declaration !== null) {
		await writeFile(join(projectDir, '.aidd', 'app.json'), JSON.stringify(declaration));
	}
	return projectDir;
}
