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
// (audit-secret-handling-retention-1792503635). Every such spawn now passes an explicit env.

const ROOT = resolve(import.meta.dir, '..', '..');
const SPAWNERS = new Set(['exec', 'execFile', 'execFileSync', 'execSync', 'spawn', 'spawnSync']);

/**
 * Spawns that may inherit, each with the reason. Their options are built elsewhere or the parent
 * has already narrowed its own environment, so `env` is absent here on purpose.
 */
const INHERITS: Record<string, string> = {
	'backend/src/services/run/spawnDetachedRun.ts':
		'options come from buildDetachedRunSpawnPlan, which sets env from buildBackendSubprocessEnv',
	'backend/src/startHelpers.ts':
		'the restart supervisor restarts the panel itself, which needs its own token',
	'cli/src/orchestrator/run/doctor.ts': 'the probe passes env when its caller gives one',
	'shared/src/lib/containedLauncher.ts':
		'runs the agent command under the environment its own spawner already narrowed',
	'shared/src/lib/detachedSpawn.ts':
		'the detached relauncher: its parent launched it with an already-filtered environment',
};

/** Every spawn call in backend, shared and cli source that names no `env`, as file:line. */
function spawnsWithoutEnv(): string[] {
	const found: string[] = [];
	for (const rel of new Bun.Glob('{backend,cli,shared}/src/**/*.ts').scanSync({ cwd: ROOT })) {
		const file = rel.replaceAll('\\', '/');
		const source = readFileSync(resolve(ROOT, file), 'utf8');
		const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
		const visit = (node: ts.Node): void => {
			if (ts.isCallExpression(node)) {
				const callee = node.expression;
				const name = ts.isIdentifier(callee)
					? callee.text
					: ts.isPropertyAccessExpression(callee)
						? callee.name.text
						: '';
				const receiver = ts.isPropertyAccessExpression(callee)
					? callee.expression.getText(sf)
					: '';
				if (SPAWNERS.has(name) && (receiver === '' || receiver === 'Bun')) {
					const namesEnv = node.arguments.some(
						(arg) =>
							ts.isObjectLiteralExpression(arg) &&
							arg.properties.some(
								(p) =>
									(ts.isPropertyAssignment(p) ||
										ts.isShorthandPropertyAssignment(p)) &&
									p.name.getText(sf) === 'env',
							),
					);
					if (!namesEnv) {
						const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
						found.push(`${file}:${line}`);
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(sf);
	}
	return found.sort();
}

describe('aidd subprocesses are started with an explicit environment', () => {
	test('every spawn names env, apart from the documented inheritors', () => {
		const all = spawnsWithoutEnv();
		// A known positive: the inheritors are found, so the walk is not vacuous.
		for (const file of Object.keys(INHERITS)) {
			expect(all.some((site) => site.startsWith(`${file}:`))).toBe(true);
		}
		expect(all.filter((site) => !(site.split(':')[0]! in INHERITS))).toEqual([]);
	});
});

describe('git started by aidd does not receive the panel credentials', () => {
	let dir = '';

	beforeEach(async () => {
		dir = await testTempDir('subprocess-env-');
		Bun.spawnSync(['git', 'init', '-q'], { cwd: dir, stderr: 'ignore', stdout: 'ignore' });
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
