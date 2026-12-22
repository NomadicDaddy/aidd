import { SAFE_BACKEND_ARG_PATTERN } from 'aidd-shared/backends/safe-arg';
import { Elysia, t } from 'elysia';

import type { WebContext } from '../context.ts';

import { launcherBodyField, requireCallerLauncher } from './launcherField.ts';
import { backendNameBody } from './schemas/backend.ts';

const safeModelArg = t.String({ pattern: SAFE_BACKEND_ARG_PATTERN });

const auditParams = t.Object({ name: t.String({ minLength: 1 }) });
const projectParams = t.Object({ projectId: t.String({ minLength: 1 }) });

const auditSaveBody = t.Object({
	content: t.String({ maxLength: 200_000, minLength: 1 }),
});

const auditLaunchBody = t.Object({
	auditAll: t.Optional(t.Boolean()),
	auditNames: t.Optional(t.Array(t.String())),
	// Optional launch-target override applied to every launched audit/review run.
	backend: t.Optional(backendNameBody),
	launcher: launcherBodyField,
	model: t.Optional(safeModelArg),
	projectIds: t.Array(t.String(), { minItems: 1 }),
	reasoningEffort: t.Optional(safeModelArg),
	review: t.Optional(t.Boolean()),
});

const profileMappingBody = t.Object({
	$schema: t.Optional(t.String()),
	rules: t.Array(t.Unknown()),
	version: t.Literal(1),
});

const profileOverridesBody = t.Object({
	$schema: t.Optional(t.String()),
	audits: t.Record(t.String(), t.String()),
	rules: t.Array(t.Unknown()),
	version: t.Literal(1),
});

export function createAuditsRoutes(context: WebContext) {
	const auditService = () => {
		if (!context.auditService) throw new Error('Audit service is unavailable.');
		return context.auditService;
	};
	return new Elysia({ prefix: '/api/v1/audits' })
		.get('/', async () => await auditService().listAuditManager())
		.get('/profile-mapping', async () => ({
			...(await auditService().getAuditProfileMapping()),
		}))
		.put(
			'/profile-mapping',
			async ({ body }) => ({
				...(await auditService().saveAuditProfileMapping(body)),
			}),
			{ body: profileMappingBody },
		)
		.get(
			'/project/:projectId',
			async ({ params }) => await auditService().listProjectAudits(params.projectId),
			{ params: projectParams },
		)
		.get(
			'/project-overrides/:projectId',
			async ({ params }) => ({
				overrides: await auditService().getProjectAuditOverrides(params.projectId),
			}),
			{ params: projectParams },
		)
		.put(
			'/project-overrides/:projectId',
			async ({ body, params }) => ({
				overrides: await auditService().saveProjectAuditOverrides(params.projectId, body),
			}),
			{ body: profileOverridesBody, params: projectParams },
		)
		.get(
			'/:name',
			async ({ params }) => ({
				definition: await auditService().readAuditDefinition(params.name),
			}),
			{ params: auditParams },
		)
		.put(
			'/:name',
			async ({ body, params }) => ({
				definition: await auditService().saveAuditDefinition(params.name, body.content),
			}),
			{ body: auditSaveBody, params: auditParams },
		)
		.post(
			'/launch',
			async ({ body }) => {
				const { launcher, ...input } = body;
				const caller = requireCallerLauncher(launcher);
				// The initiator is stamped here rather than taken from the body: a client cannot be
				// trusted to say who started something, and a request that reached this route came
				// from a person on the audits page. The launcher is the caller's claim, kept as one.
				// The scheduler's audit sweeps go through `launchAuditsForPaths` and carry the
				// occurrence's own answer.
				const request = { ...input, initiator: 'operator' as const, launcher: caller };
				return { result: await auditService().launchAudits(request) };
			},
			{ body: auditLaunchBody },
		);
}
