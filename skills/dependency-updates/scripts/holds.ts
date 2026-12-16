// Holds and the target project. Holds come from the aidd installation's own user config, whatever
// project is selected, so a target can't lift a hold its owner set; --skip adds more for one run.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/** A package that must not move, and why. */
export interface Hold {
	reason: string;
	/** The version it is held at; absent for a --skip hold, which keeps whatever is resolved. */
	version?: string;
}

/** What the skill reads from the installation's config. */
export interface InstallationConfig {
	applicationsRoot?: string;
	holds: Map<string, Hold>;
}

/**
 * The installation's user config, `~/.aidd/config.json`.
 * @returns Its path.
 */
export function userConfigPath(): string {
	return join(homedir(), '.aidd', 'config.json');
}

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function readHolds(value: unknown, path: string): Map<string, Hold> {
	const holds = new Map<string, Hold>();
	if (value === undefined) return holds;
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error(`dependencyHolds in ${path} must map each package to { version, reason }.`);
	}
	for (const [pkg, entry] of Object.entries(value)) {
		const { reason, version } = (entry ?? {}) as Record<string, unknown>;
		if (
			typeof version !== 'string' ||
			!EXACT_VERSION.test(version) ||
			typeof reason !== 'string' ||
			!reason
		) {
			throw new Error(
				`dependencyHolds.${pkg} in ${path} needs an exact version (such as 6.0.3) and a reason.`,
			);
		}
		holds.set(pkg, { reason, version });
	}
	return holds;
}

/**
 * Read the holds and applications root from the installation's config. A missing file has none;
 * a file that can't be read or a malformed hold stops the skill rather than dropping the hold.
 * @param path The config file.
 * @returns The configured holds and applications root.
 */
export function readInstallationConfig(path: string): InstallationConfig {
	if (!existsSync(path)) return { holds: new Map() };
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		throw new Error(`Can't read aidd config ${path}: ${detail}`, { cause: err });
	}
	const root = parsed.applicationsRoot;
	return {
		...(typeof root === 'string' && root !== '' ? { applicationsRoot: root } : {}),
		holds: readHolds(parsed.dependencyHolds, path),
	};
}

/**
 * Add this run's --skip packages to the configured holds. A configured hold keeps its version.
 * @param configured The installation's holds.
 * @param skips The packages named with --skip.
 * @returns Every hold for this run.
 */
export function mergeSkips(configured: Map<string, Hold>, skips: string[]): Map<string, Hold> {
	const holds = new Map(configured);
	for (const pkg of skips) {
		if (!holds.has(pkg)) holds.set(pkg, { reason: 'skipped for this run (--skip)' });
	}
	return holds;
}

/**
 * Resolve `[app]`: a path, or a bare project name under the applications root, defaulting to the
 * current directory.
 * @param raw The argument, if given.
 * @param cwd The current directory.
 * @param applicationsRoot The installation's applications root, if set.
 * @returns The project directory.
 */
export function resolveApp(
	raw: string | undefined,
	cwd: string,
	applicationsRoot: string | undefined,
): string {
	let dir = cwd;
	if (raw !== undefined && raw !== '') {
		const isPath = isAbsolute(raw) || /[\\/]/.test(raw) || raw === '.' || raw === '..';
		dir =
			isPath || applicationsRoot === undefined
				? resolve(cwd, raw)
				: resolve(applicationsRoot, raw);
	}
	if (!existsSync(join(dir, 'package.json'))) {
		throw new Error(`${dir} has no package.json; name a project path or registered project.`);
	}
	return dir;
}
