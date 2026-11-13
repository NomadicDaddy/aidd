import { isAbsolute } from 'node:path';

import { ExecutableNotFoundError, resolveExecutable } from '../lib/executables.ts';

/**
 * The absolute path of a backend CLI, for Bun.spawn without shell:true. It used to fall back to
 * the bare name when nothing on PATH matched, and Windows then looked in the working directory,
 * the project, first (external-executables-resolved-from-path). Now an absolute path is returned
 * as given, a name is resolved from PATH's absolute entries, and anything else is refused with an
 * error carrying code ENOENT, the same failure the caller already handles for a missing binary. A
 * relative path is refused too, because it would resolve against the project.
 * @param command - The configured command.
 * @param env - The environment whose PATH is searched: the one the child will run under.
 * @returns The absolute path to spawn.
 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env): string {
	if (isAbsolute(command)) return command;
	if (/[\\/]/.test(command)) throw new ExecutableNotFoundError(command);
	return resolveExecutable(command, env);
}

export function shouldDetachProcessBackend(platform: NodeJS.Platform = process.platform): boolean {
	return platform !== 'win32';
}
