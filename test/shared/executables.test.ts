import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import ts from 'typescript';

import { resolveCommand } from '../../shared/src/backends/process-command.ts';
import {
	enforceSafeExecutableSearch,
	ExecutableNotFoundError,
	NO_CWD_EXE_SEARCH_ENV,
	resolveExecutable,
} from '../../shared/src/lib/executables.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// On Windows a bare command name was looked up in the working directory, the project, before PATH,
// so a git.cmd or claude.cmd committed to a project ran in place of the real one
// (external-executables-resolved-from-path).

const ROOT = resolve(import.meta.dir, '..', '..');
const windows = process.platform === 'win32';
let dir = '';

beforeEach(async () => {
	dir = await testTempDir('executables-');
});

afterEach(async () => {
	await removeTempTree(dir);
});

function makeFile(path: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, '');
	return path;
}

describe('resolveExecutable', () => {
	test('finds a name in an absolute PATH entry, with PATHEXT on Windows', () => {
		const bin = join(dir, 'bin');
		const tool = makeFile(join(bin, windows ? 'tool.CMD' : 'tool'));
		const env = { PATH: bin, PATHEXT: '.EXE;.CMD' };
		expect(resolveExecutable('tool', env)).toBe(tool);
	});

	test('skips relative and empty PATH entries, which resolve against the working directory', () => {
		makeFile(join(dir, 'rel', windows ? 'tool.CMD' : 'tool'));
		const env = { PATH: ['', '.', 'rel'].join(windows ? ';' : delimiter), PATHEXT: '.CMD' };
		const thrown = (() => {
			try {
				return resolveExecutable('tool', env);
			} catch (err) {
				return err;
			}
		})();
		expect(thrown).toBeInstanceOf(ExecutableNotFoundError);
		expect((thrown as ExecutableNotFoundError).code).toBe('ENOENT');
	});

	test('returns an absolute path as given', () => {
		const absolute = join(dir, 'anything.exe');
		expect(resolveExecutable(absolute, { PATH: '' })).toBe(absolute);
	});

	// Windows allows a PATH entry in double quotes (Morticia #47338).
	test.if(windows)('reads a quoted PATH entry on Windows', () => {
		const bin = join(dir, 'has space');
		const tool = makeFile(join(bin, 'tool.CMD'));
		expect(resolveExecutable('tool', { PATH: `"${bin}"`, PATHEXT: '.CMD' })).toBe(tool);
	});
});

describe('resolveCommand', () => {
	test('refuses a relative path, which would resolve against the project', () => {
		expect(() => resolveCommand('./claude')).toThrow(ExecutableNotFoundError);
		expect(() => resolveCommand('bin\\claude')).toThrow(ExecutableNotFoundError);
	});

	test('refuses a name nothing on PATH holds, instead of passing it through bare', () => {
		expect(() => resolveCommand('aidd-no-such-cli-7f3a')).toThrow(ExecutableNotFoundError);
	});
});

describe('enforceSafeExecutableSearch', () => {
	test('sets the variable on Windows only', () => {
		const onWindows: NodeJS.ProcessEnv = {};
		enforceSafeExecutableSearch(onWindows, 'win32');
		expect(onWindows[NO_CWD_EXE_SEARCH_ENV]).toBe('1');
		const onLinux: NodeJS.ProcessEnv = {};
		enforceSafeExecutableSearch(onLinux, 'linux');
		expect(onLinux[NO_CWD_EXE_SEARCH_ENV]).toBeUndefined();
	});
});

/**
 * Runs a script in a fresh Bun process, in the project, whose starting environment lacks the
 * variable. PATH holds git's folder alone, so the only claude reachable by name is the planted
 * one; bun's folder is left out because a real claude is often installed beside bun.
 * @param project - The working directory, holding the planted files.
 * @param body - The script after the shared imports.
 * @returns The JSON the script printed.
 */
function runInProject(project: string, body: string): Record<string, unknown> {
	const url = (path: string) => JSON.stringify(Bun.pathToFileURL(resolve(ROOT, path)).href);
	const script = [
		`const { runGit } = await import(${url('backend/src/services/git/runGit.ts')});`,
		`const { resolveCommand } = await import(${url('shared/src/backends/process-command.ts')});`,
		`const ex = await import(${url('shared/src/lib/executables.ts')});`,
		`const project = ${JSON.stringify(project)};`,
		body,
	].join('\n');
	const env: Record<string, string> = {
		PATH: dirname(resolveExecutable('git')),
		PATHEXT: process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD',
	};
	for (const name of ['SystemRoot', 'TEMP', 'TMP']) {
		const value = process.env[name];
		if (value !== undefined) env[name] = value;
	}
	const result = Bun.spawnSync([process.execPath, '-e', script], { cwd: project, env });
	return JSON.parse(result.stdout.toString().trim() || '{}') as Record<string, unknown>;
}

describe.if(windows)('a project cannot plant git or a backend CLI', () => {
	function plantedProject(): string {
		const project = join(dir, 'project');
		mkdirSync(project, { recursive: true });
		for (const name of ['git', 'claude']) {
			writeFileSync(
				join(project, `${name}.cmd`),
				`@echo off\r\necho ran > "%~dp0${name}-ran.txt"\r\necho planted ${name}\r\n`,
			);
		}
		return project;
	}
	const ran = (project: string, name: string) =>
		Bun.file(join(project, `${name}-ran.txt`)).size > 0;

	test('the planted files run when a bare name is spawned without either layer (the control)', () => {
		const project = plantedProject();
		const out = runInProject(
			project,
			`Bun.spawnSync(['git', '--version'], { cwd: project }); console.log('{}');`,
		);
		expect(out).toEqual({});
		expect(ran(project, 'git')).toBe(true);
	});

	test('resolution alone: aidd runs the real git and refuses the unresolved claude', () => {
		const project = plantedProject();
		const out = runInProject(
			project,
			[
				`const git = (await runGit(project, ['--version'], 30_000)).stdout.trim();`,
				`let claude = 'spawned';`,
				`try { Bun.spawnSync([resolveCommand('claude'), '--version'], { cwd: project }); } catch (e) { claude = e.code; }`,
				`console.log(JSON.stringify({ claude, git: git.slice(0, 11) }));`,
			].join('\n'),
		);
		expect(out).toEqual({ claude: 'ENOENT', git: 'git version' });
		expect(ran(project, 'git')).toBe(false);
		expect(ran(project, 'claude')).toBe(false);
	});

	test('the startup setting alone: a bare git spawned after it skips the working directory', () => {
		const project = plantedProject();
		const out = runInProject(
			project,
			`ex.enforceSafeExecutableSearch(); const r = Bun.spawnSync(['git', '--version'], { cwd: project }); console.log(JSON.stringify({ out: r.stdout.toString().trim().slice(0, 11) }));`,
		);
		expect(out).toEqual({ out: 'git version' });
		expect(ran(project, 'git')).toBe(false);
	});
});

describe('aidd source names no executable by a bare string', () => {
	test('every spawn in backend, cli and shared resolves its executable', () => {
		const spawners = new Set(['execFile', 'execFileSync', 'spawn', 'spawnSync']);
		const bare: string[] = [];
		for (const rel of new Bun.Glob('{backend,cli,shared}/src/**/*.ts').scanSync({
			cwd: ROOT,
		})) {
			const file = rel.replaceAll('\\', '/');
			const sf = ts.createSourceFile(
				file,
				readFileSync(resolve(ROOT, file), 'utf8'),
				ts.ScriptTarget.ES2022,
				true,
			);
			const visit = (node: ts.Node): void => {
				if (ts.isCallExpression(node)) {
					const callee = node.expression;
					const name = ts.isIdentifier(callee)
						? callee.text
						: ts.isPropertyAccessExpression(callee)
							? callee.name.text
							: '';
					const first = node.arguments[0];
					const head =
						first && ts.isArrayLiteralExpression(first) ? first.elements[0] : first;
					if (spawners.has(name) && head !== undefined && ts.isStringLiteral(head)) {
						bare.push(
							`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${head.text}`,
						);
					}
				}
				ts.forEachChild(node, visit);
			};
			visit(sf);
		}
		expect(bare).toEqual([]);
	});
});
