import { defaultWebConfig, type ResolvedWebConfig } from 'aidd-shared/config';
import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebContext } from '../../backend/src/context.ts';

import { buildTrustedRequestHost } from '../../backend/src/originPolicy.ts';
import {
	createBearerTokenGuardPlugin,
	isPeerAuthorized,
	operatorTokenDecision,
} from '../../backend/src/plugins/bearerTokenGuard.ts';
import { errorHandlerPlugin } from '../../backend/src/plugins/errorHandler.ts';
import { createProjectWorkingTreeRoutes } from '../../backend/src/routes/projectWorkingTree.ts';
import { makeWorkingTreeRepo } from './_helpers/working-tree-repo.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// audit-git-destructive-safety-1792505776-an-agent-can-invoke-the-operator-discard-endpoint-
// without-authentication-or-conf: discard needs the configured web token from every caller,
// loopback included (Phillip #72003 on #71998), and a refusal leaves the working tree untouched.
const TOKEN = ['synthetic', 'discard', 'token'].join('-');

function discardApp(repoDir: string, authToken: string | undefined) {
	let resolved = 0;
	const web: ResolvedWebConfig =
		authToken === undefined
			? { ...defaultWebConfig, allowRemote: false }
			: { ...defaultWebConfig, allowRemote: false, authToken };
	const context = {
		config: { web },
		projectService: {
			resolveDiscoveredProject: async () => {
				resolved += 1;
				return repoDir;
			},
		},
	} as unknown as WebContext;
	// The real guard in front, as server.ts mounts it.
	const app = new Elysia()
		.use(errorHandlerPlugin)
		.use(createBearerTokenGuardPlugin(web, buildTrustedRequestHost(web, [])))
		.use(createProjectWorkingTreeRoutes(context));
	return { app, resolved: () => resolved };
}

function discard(
	app: { handle: (request: Request) => Promise<Response> },
	headers: Record<string, string>,
	paths: string[],
): Promise<Response> {
	return app.handle(
		new Request('http://localhost/api/v1/projects/p1/working-tree/discard', {
			body: JSON.stringify({ paths }),
			headers: { 'content-type': 'application/json', ...headers },
			method: 'POST',
		}),
	);
}

async function editedRepo(): Promise<string> {
	const repoDir = await makeWorkingTreeRepo();
	await writeFile(join(repoDir, 'edited.txt'), 'operator edit\n');
	await writeFile(join(repoDir, 'doomed.txt'), 'operator edit too\n');
	return repoDir;
}

const read = (repoDir: string, name: string) => Bun.file(join(repoDir, name)).text();

describe('discard needs the operator token', () => {
	test('a token-free panel answers 403 operator-token-required and leaves the edits', async () => {
		const repoDir = await editedRepo();
		try {
			const { app, resolved } = discardApp(repoDir, undefined);
			const response = await discard(app, {}, ['edited.txt']);
			expect(response.status).toBe(403);
			expect(((await response.json()) as { code?: string }).code).toBe(
				'operator-token-required',
			);
			expect(await read(repoDir, 'edited.txt')).toBe('operator edit\n');
			expect(resolved()).toBe(0);
		} finally {
			await removeTempTree(repoDir);
		}
	});

	test('a missing or wrong token answers 401 and leaves the edits', async () => {
		const repoDir = await editedRepo();
		try {
			const { app, resolved } = discardApp(repoDir, TOKEN);
			expect((await discard(app, {}, ['edited.txt'])).status).toBe(401);
			const wrong = await discard(app, { authorization: 'Bearer not-it' }, ['edited.txt']);
			expect(wrong.status).toBe(401);
			expect(await read(repoDir, 'edited.txt')).toBe('operator edit\n');
			expect(resolved()).toBe(0);
		} finally {
			await removeTempTree(repoDir);
		}
	});

	test('the configured token discards only the named paths', async () => {
		const repoDir = await editedRepo();
		try {
			const { app } = discardApp(repoDir, TOKEN);
			const response = await discard(app, { authorization: `Bearer ${TOKEN}` }, [
				'edited.txt',
			]);
			expect(response.status).toBe(200);
			expect(await read(repoDir, 'edited.txt')).toBe('original\n');
			expect(await read(repoDir, 'doomed.txt')).toBe('operator edit too\n');
		} finally {
			await removeTempTree(repoDir);
		}
	});

	test('loopback trust admits a peer the operator rule still refuses', () => {
		const web = { allowRemote: false, authToken: TOKEN };
		// The panel-wide guard lets a loopback peer through without a token...
		expect(isPeerAuthorized(web, '127.0.0.1', undefined, false)).toBe(true);
		expect(isPeerAuthorized(web, '::1', undefined, false)).toBe(true);
		// ...and the operator rule takes no peer at all, so loopback changes nothing there.
		expect(operatorTokenDecision(web, undefined)).toBe('refused');
		expect(operatorTokenDecision(web, 'not-it')).toBe('refused');
		expect(operatorTokenDecision(web, TOKEN)).toBe('ok');
		expect(operatorTokenDecision({}, TOKEN)).toBe('unconfigured');
	});
});
