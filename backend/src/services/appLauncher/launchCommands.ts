import { APP_DECLARATION_FILE, readAppDeclaration } from 'aidd-shared/metadata/app-declaration';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { HttpError } from '../errors.ts';
import {
	type CommandArgs,
	commandLabel,
	hasPackageScript,
	isSpernakitPackage,
	type ProjectPackageJson,
	readProjectPackage,
} from './shared.ts';

const DECLARATION_PATH = `.aidd/${APP_DECLARATION_FILE}`;

/** A `dev` script that runs one folder's own script: `bun run --cwd frontend dev`. */
const ONE_FOLDER_SCRIPT =
	/^\s*(?:bun\s+(?:run\s+)?--cwd[ =]|cd\s+)["']?(?:\.\/)?(?:client|frontend|web)["']?(?:\s+&&)?\s[^&|;]*$/u;

export interface LaunchCommands {
	kind: 'generic' | 'spernakit';
	/** How the launch row names the command. */
	label: string;
	start: CommandArgs;
	stop: CommandArgs | null;
}

async function isFolder(path: string): Promise<boolean> {
	return await stat(path).then(
		(entry) => entry.isDirectory(),
		() => false,
	);
}

/**
 * Whether `bun run dev` would bring up only the frontend of an app that also has a server.
 * @param projectPath The project.
 * @param pkg Its package.json.
 * @returns True when the script runs one frontend folder and a server folder sits beside it.
 */
async function devServesOnlyFrontend(
	projectPath: string,
	pkg: ProjectPackageJson,
): Promise<boolean> {
	const dev = pkg.scripts?.dev;
	if (typeof dev !== 'string' || !ONE_FOLDER_SCRIPT.test(dev)) return false;
	const servers = ['backend', 'server'].map((name) => isFolder(join(projectPath, name)));
	return (await Promise.all(servers)).includes(true);
}

function spernakitCommands(pkg: ProjectPackageJson): LaunchCommands {
	if (!hasPackageScript(pkg, 'start') || !hasPackageScript(pkg, 'stop')) {
		throw new HttpError('Spernakit project is missing required start/stop scripts', 400);
	}
	const start = ['bun', 'run', 'start'] as const;
	return {
		kind: 'spernakit',
		label: commandLabel(start),
		start,
		stop: ['bun', 'run', 'stop'],
	};
}

/**
 * The command the project declares.
 * @param projectPath The project.
 * @returns Its launch commands, or null when it declares none.
 */
async function declaredCommands(projectPath: string): Promise<LaunchCommands | null> {
	const read = await readAppDeclaration(projectPath);
	if (read.kind === 'absent') return null;
	if (read.kind === 'invalid') {
		throw new HttpError(`The app declaration in ${DECLARATION_PATH}: ${read.problem}`, 400);
	}
	const start = read.declaration.command;
	// Marked, since a row reading `bun run start` is taken for a Spernakit app's.
	return { kind: 'generic', label: `${commandLabel(start)} (declared)`, start, stop: null };
}

async function devCommands(
	projectPath: string,
	pkg: null | ProjectPackageJson,
): Promise<LaunchCommands> {
	if (pkg && !hasPackageScript(pkg, 'dev')) {
		throw new HttpError('Project is missing required dev script', 400);
	}
	if (pkg && (await devServesOnlyFrontend(projectPath, pkg))) {
		throw new HttpError(
			`The dev script starts only the frontend. Declare how the whole app starts in ${DECLARATION_PATH}`,
			400,
		);
	}
	const start = ['bun', 'run', 'dev'] as const;
	return { kind: 'generic', label: commandLabel(start), start, stop: null };
}

/**
 * How aidd starts and stops a project's app: a Spernakit app by its own scripts, any other by the
 * command it declares in `.aidd/app.json`, else by its `dev` script.
 * @param projectPath The project.
 * @returns Its launch commands.
 * @throws HttpError 400 when the project gives no command that starts the whole app.
 */
export async function resolveLaunchCommands(projectPath: string): Promise<LaunchCommands> {
	const pkg = await readProjectPackage(projectPath);
	if (pkg && isSpernakitPackage(pkg)) return spernakitCommands(pkg);
	return (await declaredCommands(projectPath)) ?? (await devCommands(projectPath, pkg));
}
