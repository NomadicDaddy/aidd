import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * Executables aidd starts by name, resolved to absolute paths before they are spawned.
 *
 * On Windows a bare command name is looked for in the working directory before PATH, unless
 * NoDefaultCurrentDirectoryInExePath is set, and aidd runs git and the backend CLIs with the
 * working directory inside the project it is operating on. A git.cmd or claude.cmd committed to a
 * project therefore ran in place of the real one (external-executables-resolved-from-path). Two
 * layers close that: the variable is set in aidd's own process at startup, which Bun.spawn and
 * node:child_process both honour when they search (measured 2026-11-13: set in the starting
 * environment or at runtime, a planted git.cmd did not run; unset, it ran under both), and every
 * named executable is resolved here from absolute PATH entries only and refused when none holds it.
 *
 * Node APIs only: run-provenance.ts uses this and is imported by the frontend's type-check.
 */

/** Windows' default extensions, used when PATHEXT is unset. */
const DEFAULT_PATHEXT = ['.COM', '.EXE', '.BAT', '.CMD'];

/** Set on Windows so a bare name is never looked up in the working directory. */
export const NO_CWD_EXE_SEARCH_ENV = 'NoDefaultCurrentDirectoryInExePath';

export class ExecutableNotFoundError extends Error {
	readonly code = 'ENOENT';
	readonly executable: string;
	constructor(executable: string) {
		super(`${executable} was not found on PATH (only absolute PATH entries are searched)`);
		this.executable = executable;
		this.name = 'ExecutableNotFoundError';
	}
}

/**
 * Turns off the working-directory search for this process and everything it starts, on Windows.
 * Called first thing by the backend and CLI entry points.
 * @param env - The environment to set it in; aidd's own by default.
 * @param platform - The platform it applies to.
 */
export function enforceSafeExecutableSearch(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): void {
	if (platform === 'win32') env[NO_CWD_EXE_SEARCH_ENV] = '1';
}

const cache = new Map<string, string>();

function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

/**
 * The absolute path of a named executable, searched for in PATH's absolute entries only. A
 * relative entry (".", an empty one, a bare folder name) is skipped, because it resolves against
 * the working directory, which is the project. An absolute path is returned as given.
 * @param name - The executable's name, or an absolute path.
 * @param env - The environment whose PATH and PATHEXT are searched.
 * @param platform - Windows adds PATHEXT extensions.
 * @returns The absolute path.
 * @throws ExecutableNotFoundError when no absolute PATH entry holds it.
 */
export function resolveExecutable(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	if (isAbsolute(name)) return name;
	const pathValue = searchPath(env);
	const key = cacheKey(name, env, platform);
	const cached = cache.get(key);
	if (cached !== undefined && isFile(cached)) return cached;
	const windows = platform === 'win32';
	const found = findOnPath(
		name,
		pathFolders(pathValue, windows),
		extensionsToTry(name, env, windows),
	);
	if (found === undefined) throw new ExecutableNotFoundError(name);
	cache.set(key, found);
	return found;
}

/** What a resolution is remembered under: everything it was found from. */
function cacheKey(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
	const pathValue = searchPath(env);
	return `${platform}\0${name}\0${pathValue}\0${env['PATHEXT'] ?? ''}`;
}

/** The PATH value to search, under either spelling Windows uses. */
function searchPath(env: NodeJS.ProcessEnv): string {
	return env['PATH'] ?? env['Path'] ?? '';
}

/**
 * The absolute folders of a PATH value, in order. Windows allows an entry in double quotes
 * ("C:\Program Files\Git\cmd"); the quotes are not part of the folder (Morticia #47338).
 */
function pathFolders(pathValue: string, windows: boolean): string[] {
	return pathValue
		.split(windows ? ';' : delimiter)
		.map((entry) => (windows ? entry.replaceAll('"', '') : entry))
		.filter((dir) => dir !== '' && isAbsolute(dir));
}

/**
 * The suffixes to try after the name: PATHEXT's on Windows, nothing elsewhere. A name that already
 * carries one of the extensions is tried as given first.
 */
function extensionsToTry(name: string, env: NodeJS.ProcessEnv, windows: boolean): string[] {
	if (!windows) return [''];
	const extensions =
		env['PATHEXT']?.split(';').filter((ext) => ext.length > 0) ?? DEFAULT_PATHEXT;
	const hasExtension = extensions.some(
		(ext) => ext !== '' && name.toUpperCase().endsWith(ext.toUpperCase()),
	);
	return hasExtension ? ['', ...extensions] : extensions;
}

/** The first file `name` plus an extension names, folder by folder, or undefined. */
function findOnPath(name: string, folders: string[], extensions: string[]): string | undefined {
	for (const dir of folders) {
		for (const ext of extensions) {
			const candidate = join(dir, name + ext);
			if (isFile(candidate)) return candidate;
		}
	}
	return undefined;
}

/**
 * git's absolute path, for every git aidd starts. Call it inside the try that handles a missing
 * git: it throws ExecutableNotFoundError (code ENOENT), as Bun.spawn does for a missing binary.
 * @returns The absolute path.
 */
export function gitExecutable(): string {
	return resolveExecutable('git');
}

/**
 * The program a project or template command names (an app's start script, a template's init, a
 * recovery gate). A bare name is resolved like any other executable, so `bun` is the operator's
 * bun and never a bun.cmd the project holds. A path, absolute or relative, is the project's own
 * choice and is used as written.
 * @param name - The command's first word.
 * @param env - The environment whose PATH is searched.
 * @returns The program to spawn.
 */
export function resolveProgram(name: string, env: NodeJS.ProcessEnv = process.env): string {
	return /[\\/]/.test(name) ? name : resolveExecutable(name, env);
}

/**
 * A command line with its program resolved by resolveProgram.
 * @param command - The program and its arguments.
 * @returns The same command, its first word resolved.
 */
export function resolveProgramCommand(command: readonly string[]): string[] {
	const [name = '', ...args] = command;
	return [resolveProgram(name), ...args];
}
