import type { WebDatabase } from '../../db/client.ts';
import type { DbCommands } from '../../db/commands.ts';
import type { TargetAppLease } from '../appLauncher/targetAppLease.ts';
import type { AppWatchdog } from '../appLauncher/watchdog.ts';
import type { ProjectService } from '../projectService.ts';
import type { RecipeService } from '../recipeService.ts';
import type { TelemetryService } from '../telemetryService.ts';
import type { BroadcastService } from './broadcastService.ts';
import type { ReportBuilder } from './reportBuilder.ts';
import type { SessionLifecycle } from './sessionLifecycle.ts';
import type { StepExecutor } from './stepExecutor.ts';

/** What PipelineService hands the LaunchService it builds. */
export interface LaunchServiceInput {
	activeExecutions: Map<string, Promise<void>>;
	/** Shutdown sets `closed`; launches and resumes are refused from then on. */
	admission: { readonly closed: boolean };
	appWatchdog?: AppWatchdog;
	broadcast: BroadcastService;
	commands: DbCommands;
	db: WebDatabase;
	forceStopFlags: Set<string>;
	lifecycle: SessionLifecycle;
	projectService: ProjectService;
	recipeService: RecipeService;
	report: ReportBuilder;
	stepExecutor: StepExecutor;
	stopFlags: Set<string>;
	/** Starts the project's app for the session if it is down, and stops it when the session ends. */
	targetAppLease?: TargetAppLease;
	telemetryService: TelemetryService;
}
