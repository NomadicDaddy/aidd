// What the project declares, what it resolved, and what `bun outdated` says is behind.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One finished command: its exit code and captured output. */
export interface CommandResult {
	code: number;
	stderr: string;
	stdout: string;
}

/** Runs a command in a directory. The script passes the real one; tests pass a fake. */
export type Runner = (cmd: string[], cwd: string) => CommandResult;

/**
 * Run a command and capture its output. A command that can't start reads as exit 127.
 * @param cmd The command and its arguments.
 * @param cwd The directory to run it in.
 * @returns Its exit code and output.
 */
export function runCommand(cmd: string[], cwd: string): CommandResult {
	try {
		const result = Bun.spawnSync(cmd, { cwd, stderr: 'pipe', stdout: 'pipe' });
		return {
			code: result.exitCode ?? 1,
			stderr: result.stderr.toString(),
			stdout: result.stdout.toString(),
		};
	} catch (err) {
		return {
			code: 127,
			stderr: err instanceof Error ? err.message : String(err),
			stdout: '',
		};
	}
}

/** One row of `bun outdated -r`. */
export interface OutdatedRow {
	current: string;
	dev: boolean;
	latest: string;
	name: string;
	update: string;
	workspace: string;
}

const HEADER = ['Package', 'Current', 'Update', 'Latest', 'Workspace'];
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

function cells(line: string): string[] {
	return line
		.slice(1, -1)
		.split('|')
		.map((cell) => cell.trim());
}

function parseRow(line: string): OutdatedRow {
	const [pkg = '', current = '', update = '', latest = '', workspace = ''] = cells(line);
	const match = /^(\S+?)(?: \((dev|peer|optional)\))?$/.exec(pkg);
	if (!match?.[1] || ![current, update, latest].every((v) => VERSION.test(v)) || !workspace) {
		throw new Error(`bun outdated printed a row this skill can't read: ${line}`);
	}
	return { current, dev: match[2] === 'dev', latest, name: match[1], update, workspace };
}

/**
 * Parse the table `bun outdated -r` prints. It has no JSON output, so anything unexpected fails
 * closed rather than being guessed at.
 * @param text The command's standard output.
 * @returns One row per outdated dependency and workspace.
 */
export function parseOutdatedTable(text: string): OutdatedRow[] {
	const lines = text.split(/\r?\n/).filter((line) => line.startsWith('|'));
	const tableLines = lines.filter((line) => !/^\|[-|]+\|$/.test(line));
	if (tableLines.length === 0) {
		if (/\|/.test(text))
			throw new Error('bun outdated printed a table this skill cannot read.');
		return [];
	}
	const [header, ...rows] = tableLines;
	if (header === undefined || cells(header).join(',') !== HEADER.join(',')) {
		throw new Error(`bun outdated printed an unexpected header: ${header ?? '(none)'}`);
	}
	return rows.map(parseRow);
}

/** A workspace from the lockfile, with its manifest. */
export interface Workspace {
	manifest: Record<string, unknown>;
	manifestPath: string;
	name: string;
	path: string;
}

/** The lockfile's workspaces and resolved packages. */
export interface Lockfile {
	packages: Record<string, unknown[]>;
	workspaces: Workspace[];
}

/**
 * Read `bun.lock` and every workspace manifest it names.
 * @param dir The project root.
 * @returns The workspaces and the resolved packages.
 */
export function readLockfile(dir: string): Lockfile {
	const lockPath = join(dir, 'bun.lock');
	if (!existsSync(lockPath)) throw new Error(`No bun.lock in ${dir}; this skill needs one.`);
	const lock = Bun.JSONC.parse(readFileSync(lockPath, 'utf8')) as {
		packages?: Record<string, unknown[]>;
		workspaces?: Record<string, { name?: string }>;
	};
	const workspaces = Object.entries(lock.workspaces ?? {}).map(([path, entry]) => {
		// Forward slashes, so the path matches git's output on every platform.
		const manifestPath = path === '' ? 'package.json' : `${path}/package.json`;
		const manifest = JSON.parse(readFileSync(join(dir, manifestPath), 'utf8')) as Record<
			string,
			unknown
		>;
		return { manifest, manifestPath, name: entry.name ?? String(manifest.name ?? path), path };
	});
	return { packages: lock.packages ?? {}, workspaces };
}

/**
 * The version the lockfile resolved for a workspace's direct dependency.
 * @param lock The lockfile.
 * @param workspace The workspace's package name.
 * @param pkg The dependency.
 * @returns The resolved version, or undefined when the lockfile has none.
 */
export function resolvedVersion(
	lock: Lockfile,
	workspace: string,
	pkg: string,
): string | undefined {
	const entry = lock.packages[`${workspace}/${pkg}`] ?? lock.packages[pkg];
	const id = entry?.[0];
	if (typeof id !== 'string') return undefined;
	const at = id.lastIndexOf('@');
	return at > 0 ? id.slice(at + 1) : undefined;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/** Where a dependency's spec lives in a manifest. */
export interface DeclaredSpec {
	field: (typeof DEPENDENCY_FIELDS)[number];
	spec: string;
}

/**
 * Find a dependency's requested spec in a manifest.
 * @param manifest The parsed package.json.
 * @param pkg The dependency.
 * @returns Its field and spec, or undefined when it isn't a direct dependency.
 */
export function declaredSpec(
	manifest: Record<string, unknown>,
	pkg: string,
): DeclaredSpec | undefined {
	for (const field of DEPENDENCY_FIELDS) {
		const specs = manifest[field];
		if (typeof specs !== 'object' || specs === null) continue;
		const spec = (specs as Record<string, unknown>)[pkg];
		if (typeof spec === 'string') return { field, spec };
	}
	return undefined;
}
