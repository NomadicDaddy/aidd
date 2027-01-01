import { Elysia, t } from 'elysia';

import type { WebContext } from '../context.ts';

import { HttpError } from '../services/errors.ts';
import { launcherBodyField, requireCallerLauncher } from './launcherField.ts';

const COMMIT = '^[0-9a-f]{40}([0-9a-f]{24})?$';

export function createPipelineSessionsRoutes(context: WebContext) {
	return new Elysia({ prefix: '/api/v1/pipeline-sessions' })
		.get('/active-count', async () => ({
			count: await context.pipelineService.countActiveSessions(),
		}))
		.get('/waiting', async () => ({
			sessions: await context.pipelineService.listWaitingSessions(),
		}))
		.get(
			'/',
			async ({ query }) => {
				const options = {
					...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
					...(query.limit !== undefined ? { limit: query.limit } : {}),
				};
				const page = await context.pipelineService.listSessions(options);
				return { nextCursor: page.nextCursor, sessions: page.items };
			},
			{
				query: t.Object({
					cursor: t.Optional(t.String()),
					limit: t.Optional(t.Numeric({ maximum: 200, minimum: 1 })),
				}),
			},
		)
		.get(
			'/:id/report',
			async ({ params }) => {
				const report = await context.pipelineService.getReport(params.id);
				if (!report) throw new HttpError(`Pipeline session not found: ${params.id}`, 404);
				return { report };
			},
			{ params: t.Object({ id: t.String() }) },
		)
		.get(
			'/:id/look',
			async ({ params }) => {
				const look = await context.pipelineService.getLook(params.id);
				if (look === undefined)
					throw new HttpError(`Pipeline session not found: ${params.id}`, 404);
				return { look };
			},
			{ params: t.Object({ id: t.String() }) },
		)
		.get(
			'/:id/evidence',
			async ({ params, query }) => {
				const evidence = await context.pipelineService.getEvidence(params.id, query.path);
				if (evidence === undefined)
					throw new HttpError(`Pipeline session not found: ${params.id}`, 404);
				return { evidence };
			},
			{ params: t.Object({ id: t.String() }), query: t.Object({ path: t.String() }) },
		)
		.post(
			'/:id/land',
			// Behind the same guards as launching a run. A refusal is an answer: the page has words for
			// each, and shows the work as it is now.
			async ({ body, params }) => {
				const landing = await context.pipelineService.landWork(
					params.id,
					body,
					context.rootDir,
				);
				if (landing === undefined)
					throw new HttpError(`Pipeline session not found: ${params.id}`, 404);
				return { landing };
			},
			{
				body: t.Object({
					destination: t.Nullable(
						t.Object({
							ref: t.String({ pattern: '^refs/heads/' }),
							tip: t.String({ pattern: COMMIT }),
						}),
					),
					head: t.String({ pattern: COMMIT }),
				}),
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/:id/send-back',
			// A refusal is an answer, as it is for landing: what the person wrote stays on the page.
			async ({ body: { launcher, ...request }, params }) => {
				const sending = await context.pipelineService.sendBack(
					params.id,
					request,
					requireCallerLauncher(launcher),
				);
				if (sending === undefined)
					throw new HttpError(`Pipeline session not found: ${params.id}`, 404);
				return { sending };
			},
			{
				body: t.Object({
					head: t.Nullable(t.String({ pattern: COMMIT })),
					launcher: launcherBodyField,
					points: t.Array(
						t.Object({
							point: t.String({ minLength: 1 }),
							text: t.String({ pattern: '\\S' }),
							title: t.String({ minLength: 1 }),
						}),
						{ maxItems: 100, minItems: 1 },
					),
					settled: t.Array(t.String({ minLength: 1 }), { maxItems: 1000 }),
				}),
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/:id/stop',
			// The first Stop lets the session's runs end at their iteration boundary and answers
			// 'stopping' while they work; `force`, offered while stopping, kills their process trees.
			async ({ body, params }) => {
				const status = await context.pipelineService.stopSession(params.id, {
					force: body?.force,
				});
				return { ok: true, status };
			},
			{
				body: t.Optional(t.Object({ force: t.Optional(t.Boolean()) })),
				params: t.Object({ id: t.String() }),
			},
		);
}
