// A project's own word on how its app is started: `.aidd/app.json`. The app launcher, the address a
// run is given and the start an agent is permitted all read it here, so they can't disagree.
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';

import { pathIsInside, physical } from '../git/owned-git-file.ts';
import { metadataPath } from './paths.ts';

export const APP_DECLARATION_FILE = 'app.json';

/** Stands for the data folder in `dataArguments`. */
const DATA_DIR = '{dataDir}';

/** The program to run. PowerShell takes a quoted one for a text, so it must need no quotes. */
const program = z
	.string()
	.regex(/^[\w./][\w:./-]*$/u, 'is one program name or path, without spaces');

/** An argument both Bash and PowerShell read as written once it is in double quotes. */
const argument = z
	.string()
	.min(1)
	.regex(/^[^"`$\\\p{Cc}]+$/u, 'may not hold a quote, backtick, $, backslash or line break')
	.refine((arg) => arg !== '--%', 'is a word PowerShell keeps for itself');

const projectFolder = z
	.string()
	.regex(/^[^\\:\p{Cc}]+$/u, 'is a folder inside the project, written with /')
	.refine(
		(path) =>
			!path.startsWith('/') && path.split('/').every((part) => !/^(?:\.{0,2})$/u.test(part)),
		'is a folder inside the project, not the project itself or a path out of it',
	);

const appDeclarationSchema = z.strictObject({
	/** The start command and its arguments, run from the project root. It listens on loopback. */
	command: z.tuple([program], argument),
	/** The arguments that point the command at a data folder, `{dataDir}` where its path goes. */
	dataArguments: z
		.array(argument)
		.refine(
			(args) => args.some((arg) => arg.includes(DATA_DIR)),
			`needs one argument with ${DATA_DIR}`,
		),
	/** The committed folder of synthetic data a run copies, from the project root. */
	fixture: projectFolder,
	/** The port the command listens on. */
	port: z.int().min(1).max(65_535),
});

export type AppDeclaration = z.infer<typeof appDeclarationSchema>;

export type AppDeclarationRead =
	| { declaration: AppDeclaration; kind: 'declared' }
	| { kind: 'absent' }
	| { kind: 'invalid'; problem: string };

/** The declaration in a JSON text, or what is wrong with it. */
export function parseAppDeclaration(text: string): Exclude<AppDeclarationRead, { kind: 'absent' }> {
	let value: unknown;
	try {
		value = JSON.parse(text) as unknown;
	} catch {
		return { kind: 'invalid', problem: 'it is not valid JSON' };
	}
	const parsed = appDeclarationSchema.safeParse(value);
	if (parsed.success) return { declaration: parsed.data, kind: 'declared' };
	const problem = parsed.error.issues
		.map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
		.join('; ');
	return { kind: 'invalid', problem };
}

/** Read `.aidd/app.json`. A file that can't be read is invalid, never absent. */
export async function readAppDeclaration(projectDir: string): Promise<AppDeclarationRead> {
	try {
		const text = await readFile(metadataPath(projectDir, APP_DECLARATION_FILE), 'utf8');
		return parseAppDeclaration(text);
	} catch (err) {
		const { code, message } = err as NodeJS.ErrnoException;
		if (code === 'ENOENT') return { kind: 'absent' };
		return { kind: 'invalid', problem: `it could not be read (${code ?? message})` };
	}
}

/** The address the declared command answers on. */
export function declaredAppUrl(declaration: AppDeclaration): string {
	return `http://127.0.0.1:${declaration.port}`;
}

/**
 * Where the declared fixture folder physically is, or null when it is missing, is no folder, or a
 * link takes it out of the project: then its content is not the synthetic data that was declared.
 */
export async function fixtureFolder(
	projectDir: string,
	declaration: AppDeclaration,
): Promise<null | string> {
	const root = physical(projectDir);
	const folder = physical(resolve(projectDir, declaration.fixture));
	if (root === null || folder === null || folder === root) return null;
	if (!pathIsInside(root, folder)) return null;
	return (await stat(folder)).isDirectory() ? folder : null;
}

/** Bare only where both shells read it as one word: PowerShell splits `-x.y`, `-a:b` and `a,b`. */
function quoted(arg: string): string {
	return /^(?:-{0,2}[\w-]+|[\w./][\w:./-]*)$/u.test(arg) ? arg : `"${arg}"`;
}

/** The whole command line that starts the app on `dataDir`, for Bash and PowerShell alike. */
export function declaredCommandLine(declaration: AppDeclaration, dataDir: string): string {
	const data = declaration.dataArguments.map((arg) => arg.replaceAll(DATA_DIR, dataDir));
	return [...declaration.command, ...data].map(quoted).join(' ');
}
