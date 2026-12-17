import { join } from 'node:path';

import { waitForState } from './wait-for-state.ts';

// Shell steps a test controls. Steps run in the project directory, one level below the workspace,
// so their marker files live in the workspace and never touch the project tree.

/**
 * A step that stays active until the test calls `releaseStep`, so a state that exists only while
 * it runs can be observed however slow the machine is. It gives up after 3000 tries, over 150
 * seconds, so a crashed test leaves nothing running.
 * @param name Names the step's marker file.
 * @returns The shell command.
 */
export function heldStep(name: string): string {
	return `for _ in $(seq 3000); do [ -f ../${name}.release ] && exit 0; sleep 0.05; done; exit 1`;
}

/**
 * Lets a held step finish, now or as soon as it starts.
 * @param workspace The project directory's parent.
 * @param name The name given to `heldStep`.
 */
export async function releaseStep(workspace: string, name: string): Promise<void> {
	await Bun.write(join(workspace, `${name}.release`), '');
}

/**
 * A step that marks its own start and then outlasts any wait, so it ends only by being stopped.
 * The step row is no substitute for the marker: it reads running before the shell is spawned.
 * @param name Names the step's marker file.
 * @returns The shell command.
 */
export function startedStep(name: string): string {
	return `touch ../${name}.started; sleep 300`;
}

/**
 * Waits until a `startedStep` command is really running.
 * @param workspace The project directory's parent.
 * @param name The name given to `startedStep`.
 */
export async function waitForStepStart(workspace: string, name: string): Promise<void> {
	await waitForState({
		awaiting: `the ${name} command to start`,
		describe: (started) => (started ? 'started' : 'no start marker'),
		done: (started) => started,
		read: () => Bun.file(join(workspace, `${name}.started`)).exists(),
	});
}
