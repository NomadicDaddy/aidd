import { describe, expect, spyOn, test } from 'bun:test';

import type { WebContext } from '../../backend/src/context.ts';
import type { PtySpawn, PtySpawnOptions } from '../../backend/src/services/terminal/ptyProvider.ts';

import { createTerminalRoutes } from '../../backend/src/routes/terminal.ts';
import { TerminalSessionManager } from '../../backend/src/services/terminal/sessionManager.ts';

const SHELLS = [
	{ args: ['-NoLogo'], id: 'pwsh', label: 'PowerShell 7', path: 'C:\\fake\\pwsh.exe' },
];

function fakeSpawn(): PtySpawn {
	let nextPid = 5000;
	return (_file: string, _args: string[], _options: PtySpawnOptions) => ({
		kill: () => {},
		onData: () => ({ dispose: () => {} }),
		onExit: () => ({ dispose: () => {} }),
		pid: nextPid++,
		resize: () => {},
		write: () => {},
	});
}

// A synthetic panel token. Every terminal operation needs it, loopback included (Phillip #72003).
const TOKEN = ['synthetic', 'terminal', 'route', 'token'].join('-');

function withToken(request: Request, token: string): Request {
	const headers = new Headers(request.headers);
	headers.set('authorization', `Bearer ${token}`);
	return new Request(request, { headers });
}

/**
 * The terminal routes on a fake PTY. `app.handle` sends the operator token, as the panel does, so
 * the behaviour tests read as before; `routes` is the unwrapped app for the token-rule tests.
 * @param spawnPty The fake PTY, or null for a host without one.
 * @param authToken The configured web token; null for a panel with none (undefined would take
 *   the default).
 * @returns The app, the routes and the session manager.
 */
function createApp(spawnPty: null | PtySpawn, authToken: null | string = TOKEN) {
	const manager = new TerminalSessionManager({
		killTree: () => Promise.resolve(),
		listShells: () => SHELLS,
		// A real directory — create() stat-validates the working directory before spawning.
		rootDir: import.meta.dir,
		spawnPty,
	});
	const context = {
		config: {
			web: {
				allowedOrigins: [],
				...(authToken === null ? {} : { authToken }),
				hostname: '127.0.0.1',
				port: 3210,
			},
		},
		terminalSessionManager: manager,
	} as unknown as WebContext;
	const routes = createTerminalRoutes(context);
	const app = { handle: (request: Request) => routes.handle(withToken(request, TOKEN)) };
	return { app, manager, routes };
}

const BASE = 'http://127.0.0.1:3210/api/v1';

describe('terminal routes', () => {
	test('GET /terminal/shells lists detected shells', async () => {
		const { app } = createApp(fakeSpawn());
		const response = await app.handle(new Request(`${BASE}/terminal/shells`));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ shells: SHELLS });
	});

	test('GET /terminal/shells is 503 when the pty provider is unavailable', async () => {
		const { app } = createApp(null);
		const response = await app.handle(new Request(`${BASE}/terminal/shells`));
		expect(response.status).toBe(503);
	});

	test('POST /terminal/sessions creates a fresh session per call', async () => {
		const { app } = createApp(fakeSpawn());
		const create = (body: Record<string, string> = {}) =>
			app.handle(
				new Request(`${BASE}/terminal/sessions`, {
					body: JSON.stringify(body),
					headers: { 'content-type': 'application/json' },
					method: 'POST',
				}),
			);
		const first = (await (await create()).json()) as {
			cwd: string;
			sessionId: string;
			shellId: string;
		};
		expect(first.shellId).toBe('pwsh');
		expect(first.cwd).toBe(import.meta.dir);
		const second = (await (await create()).json()) as { sessionId: string };
		expect(second.sessionId).not.toBe(first.sessionId);
	});

	test('POST /terminal/sessions rejects a bogus cwd with 400 and enforces the cap with 409', async () => {
		const { app } = createApp(fakeSpawn());
		const create = (body: Record<string, string> = {}) =>
			app.handle(
				new Request(`${BASE}/terminal/sessions`, {
					body: JSON.stringify(body),
					headers: { 'content-type': 'application/json' },
					method: 'POST',
				}),
			);
		const bogus = await create({ cwd: 'D:\\definitely\\not\\a\\real\\dir' });
		expect(bogus.status).toBe(400);
		for (let i = 0; i < 8; i++) expect((await create()).status).toBe(200);
		expect((await create()).status).toBe(409);
	});

	test('POST /terminal/sessions is 503 when unavailable and 400 for an unknown shell', async () => {
		const unavailable = createApp(null);
		const responseA = await unavailable.app.handle(
			new Request(`${BASE}/terminal/sessions`, {
				body: JSON.stringify({}),
				headers: { 'content-type': 'application/json' },
				method: 'POST',
			}),
		);
		expect(responseA.status).toBe(503);
		const available = createApp(fakeSpawn());
		const responseB = await available.app.handle(
			new Request(`${BASE}/terminal/sessions`, {
				body: JSON.stringify({ shellId: 'not-a-shell' }),
				headers: { 'content-type': 'application/json' },
				method: 'POST',
			}),
		);
		expect(responseB.status).toBe(400);
	});

	test('GET /terminal/sessions reflects the registry', async () => {
		const { app, manager } = createApp(fakeSpawn());
		const empty = (await (
			await app.handle(new Request(`${BASE}/terminal/sessions`))
		).json()) as { sessions: unknown[] };
		expect(empty.sessions).toEqual([]);
		const info = manager.create();
		const listed = (await (
			await app.handle(new Request(`${BASE}/terminal/sessions`))
		).json()) as { sessions: { sessionId: string }[] };
		expect(listed.sessions.map((entry) => entry.sessionId)).toEqual([info.sessionId]);
	});

	test('DELETE /terminal/sessions/:id kills a session and 404s an unknown one', async () => {
		const { app, manager } = createApp(fakeSpawn());
		const info = manager.create();
		const ok = await app.handle(
			new Request(`${BASE}/terminal/sessions/${info.sessionId}`, { method: 'DELETE' }),
		);
		expect(ok.status).toBe(200);
		expect(manager.listSessions()).toEqual([]);
		const missing = await app.handle(
			new Request(`${BASE}/terminal/sessions/${info.sessionId}`, { method: 'DELETE' }),
		);
		expect(missing.status).toBe(404);
	});
});

// audit-secret-handling-retention-1792503635-token-free-loopback-terminal-access-bypasses-the-
// stripped-native-tool-environmen: every terminal operation needs the configured token from every
// caller, and a refusal answers before the session manager is consulted.
describe('terminal routes need the operator token', () => {
	const operations = [
		{ method: 'GET', path: '/terminal/shells' },
		{ method: 'GET', path: '/terminal/sessions' },
		{ body: '{}', method: 'POST', path: '/terminal/sessions' },
		{ method: 'DELETE', path: '/terminal/sessions/any-session' },
	];

	function spyAll(manager: TerminalSessionManager): () => number {
		const spies = (['listShells', 'listSessions', 'create', 'kill'] as const).map((name) =>
			spyOn(manager, name),
		);
		return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
	}

	function request(operation: (typeof operations)[number], headers: Record<string, string>) {
		return new Request(`${BASE}${operation.path}`, {
			...(operation.body ? { body: operation.body } : {}),
			headers: { 'content-type': 'application/json', ...headers },
			method: operation.method,
		});
	}

	test('with no token configured, each operation is 403 operator-token-required and the manager is untouched', async () => {
		const { manager, routes } = createApp(fakeSpawn(), null);
		const calls = spyAll(manager);
		for (const operation of operations) {
			const response = await routes.handle(request(operation, {}));
			expect(response.status).toBe(403);
			expect(((await response.json()) as { code?: string }).code).toBe(
				'operator-token-required',
			);
		}
		expect(calls()).toBe(0);
	});

	test('a missing, wrong or query-only token is 401 and the manager is untouched', async () => {
		const { manager, routes } = createApp(fakeSpawn());
		const calls = spyAll(manager);
		for (const operation of operations) {
			expect((await routes.handle(request(operation, {}))).status).toBe(401);
			const wrong = request(operation, { authorization: 'Bearer not-the-token' });
			expect((await routes.handle(wrong)).status).toBe(401);
			// The query token is for socket upgrades only.
			const queryOnly = new Request(`${BASE}${operation.path}?token=${TOKEN}`, {
				...(operation.body ? { body: operation.body } : {}),
				headers: { 'content-type': 'application/json' },
				method: operation.method,
			});
			expect((await routes.handle(queryOnly)).status).toBe(401);
		}
		expect(calls()).toBe(0);
	});

	test('after a refused create, the same create with the token succeeds', async () => {
		const { manager, routes } = createApp(fakeSpawn());
		const create = operations[2]!;
		expect((await routes.handle(request(create, {}))).status).toBe(401);
		expect(manager.listSessions()).toEqual([]);
		const retried = await routes.handle(request(create, { authorization: `Bearer ${TOKEN}` }));
		expect(retried.status).toBe(200);
		expect(manager.listSessions()).toHaveLength(1);
	});
});
