import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

import { TELEGRAM_BOT_TOKEN_ENV, WEB_AUTH_TOKEN_ENV } from '../../shared/src/config/env-secrets.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// Bun and node:child_process hand a child the whole parent environment when `env` is left out, so
// git, process-inspection and CLI probes received the panel's own AIDD_WEB_AUTH_TOKEN and
// AIDD_TELEGRAM_BOT_TOKEN, and a project's commit hook could write them anywhere
// (inbound-api-authentication clause 16 and criterion 17). Every such spawn now passes an
// explicit env.

const ROOT = resolve(import.meta.dir, '..', '..');
const SPAWNERS = new Set(['exec', 'execFile', 'execFileSync', 'execSync', 'spawn', 'spawnSync']);
/** Names no regex, database or string method uses, so any receiver calling one is a spawn. */
const UNAMBIGUOUS = new Set(['execFile', 'execFileSync', 'spawn', 'spawnSync']);

/**
 * Spawns that may inherit, keyed by file and enclosing function, with how many spawns that function
 * holds and why. Their options are built elsewhere or the parent has already narrowed its own
 * environment. Exact call sites, not whole files, so a new spawn beside one of these still fails
 * (Roger #47142).
 */
const INHERITS: Record<string, { reason: string; sites: number }> = {
	'backend/src/services/run/spawnDetachedRun.ts#spawn': {
		reason: 'options come from buildDetachedRunSpawnPlan, which sets env from buildBackendSubprocessEnv',
		sites: 2,
	},
	'backend/src/startHelpers.ts#startRestartSupervisor': {
		reason: 'the restart supervisor restarts the panel itself, which needs its own token',
		sites: 1,
	},
	'shared/src/lib/containedLauncher.ts#main': {
		reason: 'runs the agent command under the environment its own spawner already narrowed',
		sites: 1,
	},
	'shared/src/lib/detachedSpawn.ts#runDetachedSpawn': {
		reason: 'the detached relauncher: its parent launched it with an already-filtered environment',
		sites: 1,
	},
};

/** The name of the nearest named function, method or function-valued variable around a node. */
function enclosingFunctionName(node: ts.Node): string {
	for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
		if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name !== undefined) {
			return at.name.getText();
		}
		if (
			ts.isVariableDeclaration(at) &&
			at.initializer !== undefined &&
			(ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))
		) {
			return at.name.getText();
		}
	}
	return '<module>';
}

/** What a file imports from child_process: local names of its spawners, and namespace aliases. */
function childProcessBindings(sf: ts.SourceFile): {
	functions: Set<string>;
	namespaces: Set<string>;
} {
	const functions = new Set<string>();
	const namespaces = new Set<string>();
	for (const statement of sf.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
			continue;
		if (!/^((node:)?child_process|bun)$/.test(statement.moduleSpecifier.text)) continue;
		const bindings = statement.importClause?.namedBindings;
		const defaultName = statement.importClause?.name;
		if (defaultName !== undefined) namespaces.add(defaultName.text);
		if (bindings !== undefined && ts.isNamespaceImport(bindings))
			namespaces.add(bindings.name.text);
		if (bindings !== undefined && ts.isNamedImports(bindings)) {
			for (const element of bindings.elements) {
				const imported = (element.propertyName ?? element.name).text;
				if (SPAWNERS.has(imported)) functions.add(element.name.text);
			}
		}
	}
	return { functions, namespaces };
}

/**
 * The spawn calls in one source file that name no `env`, as file:line. A spawn is a call to a
 * child_process export under any local alias, any member of a child_process namespace, Bun.spawn,
 * or an unambiguous spawner name on any other receiver (a wrapped module such as a PTY provider).
 * @param file - The path reported for each site.
 * @param source - The file's text.
 * @returns Each site as file:line, with its file#function key.
 */
function sourceSpawnsWithoutEnv(file: string, source: string): { key: string; site: string }[] {
	const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
	const { functions, namespaces } = childProcessBindings(sf);
	const found: { key: string; site: string }[] = [];
	const isSpawn = (callee: ts.Expression): boolean => {
		if (ts.isIdentifier(callee)) return functions.has(callee.text);
		if (!ts.isPropertyAccessExpression(callee) || !SPAWNERS.has(callee.name.text)) return false;
		const receiver = callee.expression.getText(sf);
		return receiver === 'Bun' || namespaces.has(receiver) || UNAMBIGUOUS.has(callee.name.text);
	};
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && isSpawn(node.expression)) {
			const namesEnv = node.arguments.some(
				(arg) =>
					ts.isObjectLiteralExpression(arg) &&
					arg.properties.some(
						(p) =>
							(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
							p.name.getText(sf) === 'env',
					),
			);
			if (!namesEnv) {
				found.push({
					key: `${file}#${enclosingFunctionName(node)}`,
					site: `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`,
				});
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return found;
}

/** Every spawn call in backend, shared and cli source that names no `env`. */
function spawnsWithoutEnv(): { key: string; site: string }[] {
	const found: { key: string; site: string }[] = [];
	for (const rel of new Bun.Glob('{backend,cli,shared}/src/**/*.ts').scanSync({ cwd: ROOT })) {
		const file = rel.replaceAll('\\', '/');
		found.push(...sourceSpawnsWithoutEnv(file, readFileSync(resolve(ROOT, file), 'utf8')));
	}
	return found.sort((a, b) => a.site.localeCompare(b.site));
}

describe('aidd subprocesses are started with an explicit environment', () => {
	test('every spawn names env, apart from the documented inheritors', () => {
		const all = spawnsWithoutEnv();
		const counts = new Map<string, number>();
		for (const { key } of all) counts.set(key, (counts.get(key) ?? 0) + 1);
		// Each inheritor holds exactly its documented spawns: found (so the walk is not vacuous), and
		// no new one beside them.
		for (const [key, { sites }] of Object.entries(INHERITS)) {
			expect({ key, sites: counts.get(key) ?? 0 }).toEqual({ key, sites });
		}
		expect(all.filter(({ key }) => !(key in INHERITS)).map(({ site }) => site)).toEqual([]);
	});

	// The first walker saw only bare and Bun. callees (Morticia #47104).
	test('the walk finds a spawn under any import form or receiver, and ignores regex exec', () => {
		const source = [
			"import * as cp from 'node:child_process';",
			"import { execFile as run, spawn } from 'child_process';",
			"import ptyModule from './pty.ts';",
			"cp.spawn('git', []);",
			"run('git', []);",
			"spawn('git', [], { env: {} });",
			'ptyModule.spawn(shell, [], {});',
			"cp.exec('ls');",
			'/x/.exec(line);',
			"sqlite.exec('PRAGMA x');",
			// Bun's own named export, called bare (Morticia #47122).
			"import { spawnSync as bunSpawnSync } from 'bun';",
			"bunSpawnSync(['git']);",
		].join('\n');
		expect(sourceSpawnsWithoutEnv('fixture.ts', source).map(({ site }) => site)).toEqual([
			'fixture.ts:4',
			'fixture.ts:5',
			'fixture.ts:7',
			'fixture.ts:8',
			'fixture.ts:12',
		]);
	});
});

describe('git started by aidd does not receive the panel credentials', () => {
	let dir = '';

	beforeEach(async () => {
		dir = await testTempDir('subprocess-env-');
		Bun.spawnSync(['git', 'init', '-q'], {
			cwd: dir,
			stderr: 'ignore',
			stdout: 'ignore',
			windowsHide: true,
		});
	});

	afterEach(async () => {
		await removeTempTree(dir);
	});

	// A git alias run through its shell, printing only whether each variable is set.
	const PROBE = [
		'-c',
		`alias.probe=!echo web=\${${WEB_AUTH_TOKEN_ENV}:+set} bot=\${${TELEGRAM_BOT_TOKEN_ENV}:+set} keep=\${AIDD_BOUNDARY_PROBE_KEEP:+set}`,
		'probe',
	];
	const EXPECTED = 'web= bot= keep=set';

	/**
	 * Runs one runner in a fresh Bun process whose starting environment holds the synthetic
	 * credentials. It has to be a fresh process: a spawn that omits env inherits the environment the
	 * parent started with, not later writes to process.env, so setting them here would prove nothing.
	 * @param modulePath - The runner's module, relative to the repository root.
	 * @param call - The expression that runs the probe, with `runner`, `dir` and `probe` in scope.
	 * @returns What the probe printed.
	 */
	function probeThrough(modulePath: string, call: string): string {
		const moduleUrl = Bun.pathToFileURL(resolve(ROOT, modulePath)).href;
		const script = [
			`const runner = await import(${JSON.stringify(moduleUrl)});`,
			`const dir = ${JSON.stringify(dir)};`,
			`const probe = ${JSON.stringify(PROBE)};`,
			`process.stdout.write(String(${call}));`,
		].join('\n');
		const env: Record<string, string> = {
			[TELEGRAM_BOT_TOKEN_ENV]: 'synthetic-bot-token',
			[WEB_AUTH_TOKEN_ENV]: 'synthetic-web-token',
			AIDD_BOUNDARY_PROBE_KEEP: 'kept',
		};
		for (const name of ['HOME', 'PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']) {
			const value = process.env[name];
			if (value !== undefined) env[name] = value;
		}
		const result = Bun.spawnSync([process.execPath, '-e', script], { cwd: ROOT, env });
		return result.stdout.toString().trim();
	}

	test('the backend git runner', () => {
		expect(
			probeThrough(
				'backend/src/services/git/runGit.ts',
				'(await runner.runGit(dir, probe, 30_000)).stdout',
			),
		).toBe(EXPECTED);
	});

	test('the CLI git runner', () => {
		expect(
			probeThrough(
				'cli/src/orchestrator/run/git-exec.ts',
				'await runner.gitOutput(dir, probe)',
			),
		).toBe(EXPECTED);
	});
});
