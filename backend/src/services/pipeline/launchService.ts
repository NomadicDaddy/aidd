import { sha256Json } from 'aidd-shared/content-hash';
import { launcherColumns } from 'aidd-shared/contracts/launcher';
import { asRunInitiator } from 'aidd-shared/metadata/active-runs';
import { createPipelineSessionId } from 'aidd-shared/pipeline/sessionId';
import { isGitRepository } from 'aidd-shared/pipeline/writeAllowlist';
import { basename } from 'node:path';

import type { WebDatabase } from '../../db/client.ts';
import type { DbCommands } from '../../db/commands.ts';
import type { PipelineSessionRecord, RecipeDefinition } from '../../types.ts';
import type { ProjectService } from '../projectService.ts';
import type { RecipeService } from '../recipeService.ts';
import type { TelemetryService } from '../telemetryService.ts';
import type { LaunchServiceInput } from './launchServiceInput.ts';
import type { ReportBuilder } from './reportBuilder.ts';
import type {
	ExecutionContext,
	LaunchPipelineInput,
	PipelineSessionRow,
	ResumeResolution,
} from './types.ts';

import { webLogger } from '../../logger.ts';
import { canonicalProjectPath } from '../../paths.ts';
import { recordDataMovement } from '../dataMovementTrace.ts';
import { ProjectBusyError } from '../errors.ts';
import { SKILL_RECIPE_PREFIX } from '../recipeService.ts';
import { scheduledNoProjectDirFor } from '../scheduled/noProjectDir.ts';
import { parseSessionParameters, resolveParameters } from './helpers.ts';
import { checkRecipeLaunch } from './launchChecks.ts';
import { normalizeLaunchTarget, resumedLaunch } from './launchTarget.ts';
import { holdSessionApp } from './sessionApp.ts';
import { PipelineSessionExecutor } from './sessionExecutor.ts';

// Refusal for a launch or resume once shutdown has closed admission.
const SHUTTING_DOWN = 'aidd web is shutting down; no new pipeline session starts.';

export class LaunchService {
	private readonly commands: DbCommands;
	private readonly db: WebDatabase;
	private readonly projectService: ProjectService;
	private readonly recipeService: RecipeService;
	private readonly report: ReportBuilder;
	private readonly sessionExecutor: PipelineSessionExecutor;
	private readonly telemetryService: TelemetryService;
	private readonly activeExecutions: Map<string, Promise<void>>;
	private readonly admission: { readonly closed: boolean };
	private readonly sessionApp: Parameters<typeof holdSessionApp>[0];

	constructor(input: LaunchServiceInput) {
		this.commands = input.commands;
		this.db = input.db;
		this.projectService = input.projectService;
		this.recipeService = input.recipeService;
		this.report = input.report;
		this.sessionExecutor = new PipelineSessionExecutor({
			broadcast: input.broadcast,
			db: input.db,
			forceStopFlags: input.forceStopFlags,
			lifecycle: input.lifecycle,
			report: input.report,
			stepExecutor: input.stepExecutor,
			stopFlags: input.stopFlags,
		});
		this.telemetryService = input.telemetryService;
		this.activeExecutions = input.activeExecutions;
		this.admission = input.admission;
		this.sessionApp = { appWatchdog: input.appWatchdog, targetAppLease: input.targetAppLease };
	}

	async launchRecipe(input: LaunchPipelineInput): Promise<PipelineSessionRecord> {
		if (this.admission.closed) throw new Error(SHUTTING_DOWN);
		const recipe = await this.recipeService.readRecipe(input.recipeId);
		// The scheduler's session for an occurrence with no project works in aidd's no-project
		// directory, decided from the server-set execution id alone; its steps inherit the session's
		// id and directory. Every other session resolves and validates the project it names.
		const noProjectDir = await scheduledNoProjectDirFor(
			this.db,
			this.projectService.getDataDir(),
			input.scheduledTaskExecutionId,
		);
		const projectDir = canonicalProjectPath(
			noProjectDir ?? (await this.projectService.resolveProjectPath(input.projectDir)),
		);
		const parameters = resolveParameters({
			parameters: input.parameters,
			projectDir,
			recipe,
		});
		// Recipe-level metadataOnly is a default; a per-launch override wins when
		// either source is true (the boundary is opt-out — once a recipe declares
		// metadata-only, every launch path enforces it).
		const metadataOnly = input.metadataOnly === true || recipe.metadataOnly === true;
		// Refuse metadata-only sessions on non-git projects: neither the CLI
		// --write-allowlist guard (which needs git snapshot/diff/revert) nor the
		// pipeline-level backstop (which needs git porcelain status) can enforce the
		// .aidd/-only write boundary without git. Proceeding unguarded would violate
		// the metadata-only promise silently.
		if (metadataOnly && !(await isGitRepository(projectDir))) {
			throw new Error(
				`Metadata-only pipeline sessions require a git repository for write-boundary enforcement; ${projectDir} is not a git repository.`,
			);
		}
		const hold = await checkRecipeLaunch({
			catalog: this.recipeService,
			hold: input.hold === true,
			metadataOnly,
			parameters,
			projectDir,
			recipe,
		});
		const sessionId = createPipelineSessionId();
		const startedAt = Date.now();
		const recipeSha256 = sha256Json(recipe);
		const launchTarget = normalizeLaunchTarget(input.launchTarget);
		// Shutdown can close admission while this launch prepares: it claims nothing then. Once its
		// claim is written, the session is in flight like any other, and boot recovery resumes it.
		if (this.admission.closed) throw new Error(SHUTTING_DOWN);
		// One session per project at a time, claimed atomically: a session's steps share the live tree
		// with anything else working there, and its write guard would charge their changes to it.
		const claim = await this.commands.startPipelineSessionIfProjectIdle({
			values: {
				currentStepIndex: 0,
				hold: hold ? 'open' : null,
				id: sessionId,
				initiator: input.initiator,
				launchBackend: launchTarget?.backend ?? null,
				...launcherColumns(input.launcher),
				launchModel: launchTarget?.model ?? null,
				launchReasoningEffort: launchTarget?.reasoningEffort ?? null,
				metadataOnly: metadataOnly ? 1 : 0,
				parametersJson: JSON.stringify(parameters),
				projectName: basename(projectDir),
				projectPath: projectDir,
				recipeId: recipe.id,
				recipeName: recipe.name,
				recipeSha256,
				scheduledTaskExecutionId: input.scheduledTaskExecutionId ?? null,
				startedAt,
				status: 'queued',
				totalSteps: recipe.steps.length,
			},
		});
		if (claim.kind === 'busy') {
			throw new ProjectBusyError(
				`${basename(projectDir)} already has an active ${claim.activeKind === 'session' ? 'pipeline session' : 'run'} (${claim.activeId}); wait for it to finish before starting ${recipe.name}.`,
			);
		}
		recordDataMovement({
			category: 'database',
			operation: 'pipeline.session.insert',
			status: 'success',
			summary: { recipeId: recipe.id, sessionId, totalSteps: recipe.steps.length },
			target: 'pipelineSessions',
		});
		const session = await this.report.getSession(sessionId);
		if (!session) throw new Error(`Pipeline session was not persisted: ${sessionId}`);
		// Synthetic `skill:<id>` sessions are one-shot skill launches; the
		// skill step itself records the (sole) telemetry event, so the wrapper
		// recipe is invisible in telemetry.
		const invocationId = recipe.id.startsWith(SKILL_RECIPE_PREFIX)
			? undefined
			: await this.telemetryService.recordStart({
					projectName: basename(projectDir),
					projectPath: projectDir,
					resourceId: recipe.id,
					resourceName: recipe.name,
					resourceSha256: recipeSha256,
					resourceType: 'recipe',
					sessionId,
					source: input.source ?? 'web',
					startedAt,
				});
		// Invariant: one live execution per session id (a second would duplicate step rows).
		if (this.activeExecutions.has(sessionId)) {
			throw new Error(`Pipeline session ${sessionId} already has an active execution.`);
		}
		// Preflight and supervise the project's app before the first step runs. A session whose
		// steps verify against a dead app does not fail — every step parks its feature and the
		// session reports green — so the app has to be brought up front and kept up.
		const releaseApp = await holdSessionApp(this.sessionApp, projectDir, sessionId);
		const execution = this.sessionExecutor
			.execute(recipe, {
				depth: 0,
				displayOrder: 0,
				hold,
				initiator: input.initiator,
				invocationId,
				launcher: input.launcher,
				launchTarget,
				lineage: [recipe.id],
				metadataOnly,
				parameters,
				projectDir,
				scheduledTaskExecutionId: input.scheduledTaskExecutionId,
				sessionId,
				source: input.source ?? 'web',
			})
			.catch(() => {
				// Background execution failures (including post-shutdown DB errors) are
				// swallowed here so they never bubble as unhandled rejections. The session
				// row itself is reconciled to a terminal state inside executeSession's
				// catch/finally; if both update paths fail (e.g. the DB is already closed)
				// there's nothing actionable left to do.
			})
			.finally(() => {
				this.activeExecutions.delete(sessionId);
				void releaseApp();
			});
		this.activeExecutions.set(sessionId, execution);
		return session;
	}

	// Picks up a previously-launched session whose orchestration loop died with web. The
	// session row stays put (no new id, no duplicate telemetry recordStart); we only kick
	// off a fresh background execution that resumes from the resolution coordinates.
	resumeSession(input: {
		recipe: RecipeDefinition;
		resolution: ResumeResolution;
		session: PipelineSessionRow;
	}): void {
		if (this.refusedAtShutdown(input.session.id)) return;
		// A second concurrent execution duplicates step rows; a live session is not stale.
		if (this.activeExecutions.has(input.session.id)) {
			webLogger.warn(
				{ sessionId: input.session.id },
				'resumeSession skipped: session already has an active execution',
			);
			return;
		}
		const parameters = parseSessionParameters(input.session.parametersJson);
		const context: ExecutionContext = {
			depth: 0,
			displayOrder: input.resolution.displayOrder,
			hold: input.session.hold !== null,
			// Read back rather than re-derived. A session with NULL here has nothing recorded, and
			// the source-based derivation is all that is left to go on for it — for every session
			// that recorded one, a Run now that crashed and resumed stays the operator's work.
			initiator:
				asRunInitiator(input.session.initiator) ??
				(input.session.scheduledTaskExecutionId ? 'automatic' : 'operator'),
			...resumedLaunch(input.session),
			lineage: [input.recipe.id],
			metadataOnly: input.session.metadataOnly === 1,
			parameters,
			projectDir: input.session.projectPath,
			scheduledTaskExecutionId: input.session.scheduledTaskExecutionId ?? undefined,
			sessionId: input.session.id,
			source: input.session.scheduledTaskExecutionId ? 'scheduled' : 'web',
		};
		// resumeSession is synchronous by contract, so the preflight runs alongside the resumed
		// execution rather than ahead of it; a crashed app is restarted a beat later either way.
		const appHeld = holdSessionApp(this.sessionApp, context.projectDir, input.session.id);
		const execution = this.resumeExecution(input.recipe, context, input.resolution)
			.catch(() => {
				// Mirrors launchRecipe — resumed executions also swallow post-shutdown DB
				// rejections at this boundary so they never bubble as unhandled rejections.
			})
			.finally(() => {
				this.activeExecutions.delete(input.session.id);
				void appHeld.then((releaseApp) => releaseApp());
			});
		this.activeExecutions.set(input.session.id, execution);
	}

	/**
	 * Whether shutdown has closed admission, logging the refused resume when it has.
	 * @param sessionId The session that would have resumed.
	 * @returns True when the resume must not start.
	 */
	private refusedAtShutdown(sessionId: string): boolean {
		if (this.admission.closed) webLogger.warn({ sessionId }, SHUTTING_DOWN);
		return this.admission.closed;
	}

	/**
	 * Recovers the session's root invocation, then resumes.
	 *
	 * The context above reads `initiator`, `launcher` and `launchTarget` back off the session row
	 * for one reason: this is the same session, and what it recorded at launch stays true across a
	 * web restart. Its root invocation is the same kind of fact, but it lives in the telemetry
	 * event rather than on the row, so it is fetched here — before any step runs, because a step
	 * that starts without it records a child event with a parent resource id and a NULL parent
	 * invocation, which the nested/top-level split on /telemetry counts as a top-level launch.
	 * @param recipe
	 * @param context
	 * @param resolution
	 */
	private async resumeExecution(
		recipe: RecipeDefinition,
		context: ExecutionContext,
		resolution: ResumeResolution,
	): Promise<void> {
		context.invocationId = await this.telemetryService.findSessionRootInvocationId(
			context.sessionId,
		);
		await this.sessionExecutor.resume(recipe, context, resolution);
	}
}
