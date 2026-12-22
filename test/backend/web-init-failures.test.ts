import { defaultWebConfig } from 'aidd-shared/config';
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { WebContext } from '../../backend/src/context.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { buildTrustedRequestHost } from '../../backend/src/originPolicy.ts';
import { createBearerTokenGuardPlugin } from '../../backend/src/plugins/bearerTokenGuard.ts';
import { securityHeadersPlugin } from '../../backend/src/plugins/securityHeaders.ts';
import { createProjectInitFailureRoutes } from '../../backend/src/routes/projectInitFailures.ts';
import { ProjectInitFailureService } from '../../backend/src/services/project/initFailureService.ts';
import {
	dismissInitFailure,
	getInitFailureLogPath,
	getOpenInitFailure,
	listOpenInitFailures,
	recordInitFailure,
} from '../../backend/src/services/project/initFailures.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

function freshDb() {
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	return { db: wrapWebDatabase(sqlite).db, sqlite };
}

const SAMPLE = {
	description: 'A broken scaffold',
	errorSummary: 'Template "spernakit" init failed with exit code 1.',
	logPath: 'D:/data/run-logs/spernakit-init-123.log',
	name: 'broken-app',
	quarantinePath: 'D:/apps/broken-app.failed-123',
	root: 'D:/apps',
	targetPath: 'D:/apps/broken-app',
	template: 'spernakit',
	templateUrl: null,
};

describe('project init failures', () => {
	test('records, lists, exposes log path, and resolves a single open failure', async () => {
		const { db, sqlite } = freshDb();
		try {
			await recordInitFailure(db, SAMPLE);
			const open = await listOpenInitFailures(db);
			expect(open).toHaveLength(1);
			expect(open[0]).toMatchObject({
				description: 'A broken scaffold',
				errorSummary: SAMPLE.errorSummary,
				hasLog: true,
				name: 'broken-app',
				quarantinePath: SAMPLE.quarantinePath,
				root: 'D:/apps',
				targetPath: 'D:/apps/broken-app',
				template: 'spernakit',
			});
			const id = open[0]!.id;
			expect(await getInitFailureLogPath(db, id)).toBe(SAMPLE.logPath);
			expect(await getOpenInitFailure(db, id)).toBeDefined();
		} finally {
			sqlite.close();
		}
	});

	test('dismiss removes the failure from the open list and is idempotent', async () => {
		const { db, sqlite } = freshDb();
		try {
			await recordInitFailure(db, SAMPLE);
			const id = (await listOpenInitFailures(db))[0]!.id;

			expect(await dismissInitFailure(db, id)).toBe(true);
			expect(await listOpenInitFailures(db)).toHaveLength(0);
			expect(await getOpenInitFailure(db, id)).toBeUndefined();
			// Second dismiss is a no-op (already dismissed → not in the open set).
			expect(await dismissInitFailure(db, id)).toBe(false);
		} finally {
			sqlite.close();
		}
	});

	test('a github-template failure round-trips its retryable source', async () => {
		const { db, sqlite } = freshDb();
		try {
			await recordInitFailure(db, {
				...SAMPLE,
				template: 'github:owner/repo',
				templateUrl: 'owner/repo#v2',
			});
			const open = await listOpenInitFailures(db);
			expect(open[0]?.template).toBe('github:owner/repo');
			// The parseable source (ref included) is what the retry route forwards.
			expect(open[0]?.templateUrl).toBe('owner/repo#v2');
		} finally {
			sqlite.close();
		}
	});

	test('retry forwards a github failure as templateUrl, not a registry template name', async () => {
		const { db, sqlite } = freshDb();
		try {
			const failureService = new ProjectInitFailureService(db);
			await failureService.record({
				...SAMPLE,
				template: 'github:owner/repo',
				templateUrl: 'owner/repo#v2',
			});
			const id = (await failureService.listOpen())[0]!.id;

			const captured: { template?: string; templateUrl?: string }[] = [];
			const context = {
				initFailureService: failureService,
				pipelineService: {
					launchRecipe: () => Promise.resolve({ id: 'intake-1' }),
				},
				projectService: {
					createProject: (input: { template?: string; templateUrl?: string }) => {
						captured.push(input);
						return Promise.resolve({
							intakeSessionId: 'intake-1',
							mode: 'fresh',
							path: SAMPLE.targetPath,
							projectId: 'p1',
							runId: null,
						});
					},
				},
				runService: {
					launchRun: () => Promise.resolve({ id: 'run-1' }),
					purgeProjectRuns: () => Promise.resolve(0),
				},
			} as unknown as WebContext;
			const app = createProjectInitFailureRoutes(context);

			const response = await app.handle(
				new Request(`http://127.0.0.1:3210/api/v1/projects/init-failures/${id}/retry`, {
					body: JSON.stringify({ launcher: 'test' }),
					headers: { 'content-type': 'application/json' },
					method: 'POST',
				}),
			);

			expect(response.status).toBe(200);
			// The pseudo-name 'github:owner/repo' is not a registry entry: retrying by name
			// would 400 with "Unknown project template". The persisted source must win.
			expect(captured).toHaveLength(1);
			expect(captured[0]?.templateUrl).toBe('owner/repo#v2');
			expect(captured[0]?.template).toBeUndefined();
			// A successful retry dismisses the failure.
			expect(await failureService.listOpen()).toHaveLength(0);
		} finally {
			sqlite.close();
		}
	});

	test('hasLog is false when no log path was captured (spawn-error path)', async () => {
		const { db, sqlite } = freshDb();
		try {
			await recordInitFailure(db, { ...SAMPLE, logPath: null, quarantinePath: null });
			const open = await listOpenInitFailures(db);
			expect(open[0]?.hasLog).toBe(false);
			expect(open[0]?.quarantinePath).toBeNull();
		} finally {
			sqlite.close();
		}
	});
});

// audit-feature-integration-1793594921-failed-init-log-links-bypass-the-authenticated-api-
// transport: the real guard in front of the real log route. A forwarded request without the
// header is refused before the log is looked up; one with the header gets the text.
describe('the guarded init-failure log route', () => {
	const token = ['synthetic', 'guard', 'token'].join('-');
	const url = 'http://127.0.0.1:3210/api/v1/projects/init-failures/f1/log';
	const forwarded = { 'x-forwarded-for': '192.0.2.10' };

	async function guardedLogApp() {
		const dir = await testTempDir('aidd-init-log-guard-');
		const logPath = join(dir, 'init.log');
		await writeFile(logPath, 'step 1 ok\nstep 2 <failed>\n');
		let lookups = 0;
		const context = {
			initFailureService: {
				getLogPath: async () => {
					lookups += 1;
					return logPath;
				},
			},
		} as unknown as WebContext;
		const web = { ...defaultWebConfig, allowRemote: true, authToken: token };
		// In server.ts's order: the global security-headers mapper, which JSON-encodes any value
		// that is not a Response, then the guard, then the routes.
		const app = new Elysia()
			.use(securityHeadersPlugin)
			.use(createBearerTokenGuardPlugin(web, buildTrustedRequestHost(web, [])))
			.use(createProjectInitFailureRoutes(context));
		return { app, dir, lookups: () => lookups };
	}

	test('a forwarded request without the header is denied before the log is read', async () => {
		const { app, dir, lookups } = await guardedLogApp();
		try {
			const response = await app.handle(new Request(url, { headers: forwarded }));
			expect(response.status).toBe(401);
			const queryOnly = await app.handle(
				new Request(`${url}?token=${token}`, { headers: forwarded }),
			);
			expect(queryOnly.status).toBe(401);
			expect(lookups()).toBe(0);
		} finally {
			await removeTempTree(dir);
		}
	});

	test('a forwarded request with a valid header receives the log text', async () => {
		const { app, dir, lookups } = await guardedLogApp();
		try {
			const response = await app.handle(
				new Request(url, { headers: { ...forwarded, authorization: `Bearer ${token}` } }),
			);
			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toContain('text/plain');
			expect(await response.text()).toBe('step 1 ok\nstep 2 <failed>\n');
			expect(lookups()).toBe(1);
		} finally {
			await removeTempTree(dir);
		}
	});
});
