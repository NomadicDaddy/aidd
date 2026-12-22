import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import { SAFE_BACKEND_ARG_PATTERN } from 'aidd-shared/backends/safe-arg';
import { Elysia, t } from 'elysia';

import type { WebContext } from '../context.ts';
import type { RunOutputWindowRequest } from '../services/run/output.ts';
import type { RunLaunchRequest, WebRunMode } from '../types.ts';

import { normalizeAuditNames } from '../services/audit/auditHelpers.ts';
import { DirectiveLaunchService } from '../services/directiveLaunchService.ts';
import { HttpError } from '../services/errors.ts';
import { readRunCommits } from '../services/run/commits.ts';
import { launcherBodyField, launcherOnlyBody, requireCallerLauncher } from './launcherField.ts';
import { backendNameBody } from './schemas/backend.ts';

const safeBackendArg = t.String({ pattern: SAFE_BACKEND_ARG_PATTERN });

const launchBody = t.Object({
	auditAll: t.Optional(t.Boolean()),
	auditFindings: t.Optional(t.Boolean()),
	auditFindingsSource: t.Optional(t.String()),
	auditNames: t.Optional(t.Array(t.String())),
	backend: t.Optional(backendNameBody),
	checkArtifacts: t.Optional(t.Boolean()),
	execBackend: t.Optional(backendNameBody),
	execModel: t.Optional(safeBackendArg),
	// Free-form additional CLI flags, tokenized (quote-aware) and appended to the launch
	// argv. Passed as an args array to Bun.spawn — no shell — so there is no injection
	// surface; user-supplied flags win over earlier defaults via the parser's last-wins.
	extraArgs: t.Optional(t.String()),
	feature: t.Optional(t.String()),
	filterBy: t.Optional(t.String()),
	filterValue: t.Optional(t.String()),
	// "Run anyway" after a refusal for a resting backend.
	ignoreRest: t.Optional(t.Boolean()),
	interview: t.Optional(t.Boolean()),
	launcher: launcherBodyField,
	maxIterations: t.Optional(t.Number()),
	// Modes accepted by the generic launch route. Director and directive use dedicated entry
	// points instead: director cycles, and directive recipe/skill/operator launchers.
	mode: t.Optional(
		t.Union([
			t.Literal('audit'),
			t.Literal('coding'),
			t.Literal('interview'),
			t.Literal('todo'),
			t.Literal('triumvirate'),
			t.Literal('validate'),
		]),
	),
	model: t.Optional(safeBackendArg),
	overseerBackend: t.Optional(backendNameBody),
	overseerModel: t.Optional(safeBackendArg),
	pipelineSessionId: t.Optional(t.String()),
	projectDir: t.String(),
	prompt: t.Optional(t.String()),
	reasoningEffort: t.Optional(safeBackendArg),
	secondaryBackend: t.Optional(backendNameBody),
	secondaryModel: t.Optional(safeBackendArg),
	simulation: t.Optional(t.Boolean()),
	validate: t.Optional(t.Boolean()),
});

const directiveLaunchBody = t.Object({
	backend: t.Optional(backendNameBody),
	executionIntent: t.Union([t.Literal('apply-changes'), t.Literal('review-only')]),
	ignoreRest: t.Optional(t.Boolean()),
	launcher: launcherBodyField,
	model: t.Optional(safeBackendArg),
	projectDir: t.String({ minLength: 1 }),
	prompt: t.String(),
	reasoningEffort: t.Optional(safeBackendArg),
});

async function launchTrackedRun(
	context: WebContext,
	input: RunLaunchRequest,
	mode: WebRunMode,
	launcher: RunLauncher,
) {
	if (input.auditNames) input = { ...input, auditNames: normalizeAuditNames(input.auditNames) };
	// The Runs launch surfaces: a backend in this request is somebody's pick for this run.
	const run = await context.runService.launchRun(input, {
		backendChoice: 'person',
		initiator: 'operator',
		launcher,
	});
	// Direct operator launches record telemetry with resourceType='run' so they
	// appear on the telemetry dashboard alongside launches from the Runs page.
	await context.telemetryService.recordStart({
		backend: run.backend,
		model: run.model,
		projectName: run.projectName,
		projectPath: run.projectPath,
		resourceId: run.id,
		resourceName: `${mode} · ${run.projectName}`,
		resourceType: 'run',
		runId: run.id,
		source: 'web',
		startedAt: run.startedAt,
	});
	return run;
}

function outputWindow(query: {
	endByte?: number;
	startByte?: number;
}): RunOutputWindowRequest | undefined {
	if (query.startByte === undefined && query.endByte === undefined) return undefined;
	if (query.startByte === undefined || query.endByte === undefined) {
		throw new HttpError('Run output requests must include both startByte and endByte.', 400);
	}
	return { endByte: query.endByte, startByte: query.startByte };
}

// Run routes expose one active-run surface: web-supervised subprocess rows plus CLI heartbeat
// files. Durable completed history is still read from project `.aidd` metadata by project
// endpoints.
export function createRunsRoutes(context: WebContext) {
	// Stateless, and built here rather than injected so a context assembled without the execution
	// services (tests, and any partially wired host) still serves the directive route.
	const directives = new DirectiveLaunchService(context.runService, context.telemetryService);
	return new Elysia({ prefix: '/api/v1/runs' })
		.get(
			'/',
			async ({ query }) => {
				const options = {
					...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
					...(query.limit !== undefined ? { limit: query.limit } : {}),
					...(query.status !== undefined ? { status: query.status } : {}),
					...(query.topLevel !== undefined
						? { topLevel: query.topLevel === 'true' }
						: {}),
				};
				const page = query.projectPath
					? await context.runService.listRunsForProjectPage(query.projectPath, options)
					: await context.runService.listRunsPage(options);
				return { nextCursor: page.nextCursor, runs: page.items };
			},
			{
				query: t.Object({
					cursor: t.Optional(t.String()),
					limit: t.Optional(t.Numeric({ maximum: 200, minimum: 1 })),
					projectPath: t.Optional(t.String()),
					status: t.Optional(
						t.Union([
							t.Literal('completed'),
							t.Literal('failed'),
							t.Literal('killed'),
							t.Literal('queued'),
							t.Literal('running'),
							t.Literal('stopped'),
							t.Literal('waiting_approval'),
						]),
					),
					// Query strings arrive as text, so accept literal 'true'/'false' rather
					// than relying on t.Boolean() coercion for query params.
					topLevel: t.Optional(t.Union([t.Literal('true'), t.Literal('false')])),
				}),
			},
		)
		.post(
			'/directive',
			async ({ body }) => {
				const launcher = requireCallerLauncher(body.launcher);
				const run = await directives.launchDirective({
					...(body.backend !== undefined ? { backend: body.backend } : {}),
					backendChoice: 'person',
					executionIntent: body.executionIntent,
					...(body.ignoreRest === true ? { ignoreRest: true } : {}),
					initiator: 'operator',
					launcher,
					...(body.model !== undefined ? { model: body.model } : {}),
					projectDir: body.projectDir,
					prompt: body.prompt,
					...(body.reasoningEffort !== undefined
						? { reasoningEffort: body.reasoningEffort }
						: {}),
					source: 'web',
				});
				return { run };
			},
			{ body: directiveLaunchBody },
		)
		.get(
			'/:id',
			async ({ params }) => {
				const run = await context.runService.getRunRecord(params.id);
				if (!run) return { run: null };
				return { run };
			},
			{ params: t.Object({ id: t.String() }) },
		)
		.get(
			'/:id/output',
			async ({ params, query }) =>
				await context.runService.readOutput(params.id, outputWindow(query)),
			{
				params: t.Object({ id: t.String() }),
				query: t.Object({
					endByte: t.Optional(t.Numeric()),
					startByte: t.Optional(t.Numeric()),
				}),
			},
		)
		.get(
			'/:id/commits',
			async ({ params }) => {
				const run = await context.runService.getRunRecord(params.id);
				const held = run ? await context.runService.heldWork(run) : {};
				return { ...(await readRunCommits(run, params.id)), ...held };
			},
			{ params: t.Object({ id: t.String() }) },
		)
		.post(
			'/',
			async ({ body }) => {
				const { launcher, ...request } = body;
				const caller = requireCallerLauncher(launcher);
				const mode = request.mode ?? 'coding';
				const run = await launchTrackedRun(context, request, mode, caller);
				return { run };
			},
			{
				body: launchBody,
			},
		)
		.post(
			'/:id/continue',
			async ({ body, params }) => {
				const launcher = requireCallerLauncher(body?.launcher);
				// Follow-up launch for a continuation-eligible terminal run (wall-clock timeout
				// with work remaining, or initializer completion). Same launch target, plain
				// coding mode; telemetry start is recorded inside the service so the manual and
				// auto-chain paths stay identical.
				const run = await context.runService.continueRun(params.id, launcher);
				return { run };
			},
			{ body: launcherOnlyBody, params: t.Object({ id: t.String() }) },
		)
		.post(
			'/:id/stop',
			async ({ params }) => {
				await context.runService.stopRun(params.id);
				return { ok: true };
			},
			{ params: t.Object({ id: t.String() }) },
		)
		.post(
			'/:id/kill',
			async ({ params }) => {
				await context.runService.killRun(params.id);
				return { ok: true };
			},
			{ params: t.Object({ id: t.String() }) },
		);
}
