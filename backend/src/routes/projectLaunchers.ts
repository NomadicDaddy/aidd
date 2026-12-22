import type { LaunchTargetOverrides } from 'aidd-shared/plan/launch-target';

import type { WebContext } from '../context.ts';
import type { RunLaunchRequest } from '../types.ts';

import { launchProjectIntake } from '../services/project/intakeLaunch.ts';
import { requireCallerLauncher } from './launcherField.ts';

/**
 * The two ways a project route launches work, both recording the caller's launcher: a coding run
 * (create, start implementation, a retried failure) and the project-intake session (create,
 * import, a retried failure). The label is parsed here, which each route does first, so a refused
 * label (a 400 naming `launcher`) stops the route before the project is created, changed or
 * imported.
 * @param context The web context.
 * @param rawLauncher The body's `launcher`, as received.
 * @returns The run and intake launchers the project service takes.
 */
export function projectLaunchers(context: WebContext, rawLauncher: unknown) {
	const launcher = requireCallerLauncher(rawLauncher);
	return {
		intake: (projectDir: string, launchTarget?: LaunchTargetOverrides) =>
			launchProjectIntake(context.pipelineService, projectDir, launcher, launchTarget),
		run: (input: RunLaunchRequest) =>
			context.runService.launchRun(input, { initiator: 'operator', launcher }),
	};
}
