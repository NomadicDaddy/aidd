import { describe, expect, test } from 'bun:test';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Every executable aidd spawns is resolved from PATH's absolute entries before it is started, or
// named exactly where that happened (external-executables-resolved-from-path). The first guard
// looked only for string literals and missed a variable spawn in doctor.ts (Roger #47346).

const ROOT = resolve(import.meta.dir, '..', '..');
/** Calls that resolve an executable, or a whole command line, from PATH's absolute entries. */
const RESOLVERS = new Set([
	'gitExecutable',
	'resolveCommand',
	'resolveExecutable',
	'resolveProgram',
	'resolveProgramCommand',
]);

/**
 * Spawns whose executable is resolved before it reaches the call, keyed by file and enclosing
 * function, with how many such spawns that function holds. Each names where the path comes from.
 */
const RESOLVED_ELSEWHERE: Record<string, { from: string; sites: number }> = {
	'backend/src/services/pipeline/shellCommandRunner.ts#run': {
		from: 'containment.prepare argv, headed by resolvedBash()’s absolute path or the contained launcher',
		sites: 1,
	},
	'backend/src/services/run/spawnDetachedRun.ts#spawn': {
		from: 'argv, whose head is resolveExecutable(launcher) two lines above',
		sites: 2,
	},
	'backend/src/services/terminal/ptyProvider.ts#assertNativeLibraryUsable': {
		from: 'NO_SUCH_PROGRAM, a name that must not run: the probe only tests the native library',
		sites: 1,
	},
	'backend/src/services/terminal/ptyProvider.ts#spawn': {
		from: 'the shell path shellDetection found with Bun.which, absolute',
		sites: 1,
	},
	'backend/src/services/terminal/shellDetection.ts#listWslDistros': {
		from: "Bun.which('wsl'), absolute",
		sites: 1,
	},
	'cli/src/orchestrator/run/audit-dependencies-process.ts#startInstall': {
		from: 'evidence.command, which audit-dependencies-evidence.ts heads with process.execPath',
		sites: 1,
	},
	'shared/src/agent/tools/shell.ts#runBash': {
		from: "resolvedBash()'s absolute path",
		sites: 1,
	},
	'shared/src/lib/containedLauncher.ts#main': {
		from: 'the command after --, which its spawner resolved before launching the launcher',
		sites: 1,
	},
	'shared/src/lib/detachedSpawn.ts#runDetachedSpawn': {
		from: 'the payload argv, headed by process.execPath in buildDetachedRunSpawnPlan',
		sites: 1,
	},
	'shared/src/run-provenance-resolve.ts#boundedCommand': {
		from: "command, headed by gitExecutable() in boundedGitProbe or resolvedBash()'s absolute path in shell-wide-root-env.ts gitThroughBash",
		sites: 1,
	},
};

/** The name of the nearest named function, or function-valued variable, around a node. */
function enclosingName(node: ts.Node): string {
	for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
		if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name)
			return at.name.getText();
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

/** The expression naming a spawn's executable: an argv's head, a {cmd} head, or the argument. */
function executableOf(call: ts.CallExpression): ts.Expression | undefined {
	const first = call.arguments[0];
	if (first === undefined) return undefined;
	if (ts.isArrayLiteralExpression(first)) return first.elements[0];
	if (ts.isObjectLiteralExpression(first)) {
		for (const p of first.properties) {
			if (ts.isPropertyAssignment(p) && p.name.getText() === 'cmd') {
				return ts.isArrayLiteralExpression(p.initializer)
					? p.initializer.elements[0]
					: p.initializer;
			}
		}
		return undefined;
	}
	return first;
}

function isResolved(expression: ts.Expression): boolean {
	if (ts.isCallExpression(expression)) {
		const callee = expression.expression;
		const name = ts.isIdentifier(callee)
			? callee.text
			: ts.isPropertyAccessExpression(callee)
				? callee.name.text
				: '';
		return RESOLVERS.has(name);
	}
	return expression.getText() === 'process.execPath';
}

describe('aidd source spawns no executable it has not resolved', () => {
	test('every spawn resolves its executable, or names exactly where it was resolved', () => {
		const spawners = new Set(['execFile', 'execFileSync', 'spawn', 'spawnSync']);
		const unresolved: { key: string; site: string }[] = [];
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
				if (ts.isCallExpression(node) && node.arguments.length > 0) {
					const callee = node.expression;
					const name = ts.isIdentifier(callee)
						? callee.text
						: ts.isPropertyAccessExpression(callee)
							? callee.name.text
							: '';
					// A whole command line passed through a resolver is resolved too.
					const whole = node.arguments[0];
					const executable = executableOf(node);
					if (
						spawners.has(name) &&
						!(whole !== undefined && isResolved(whole)) &&
						(executable === undefined || !isResolved(executable))
					) {
						const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
						unresolved.push({
							key: `${file}#${enclosingName(node)}`,
							site: `${file}:${line}`,
						});
					}
				}
				ts.forEachChild(node, visit);
			};
			visit(sf);
		}
		const counts = new Map<string, number>();
		for (const { key } of unresolved) counts.set(key, (counts.get(key) ?? 0) + 1);
		// Each documented site holds exactly its spawns (found, so the walk is not vacuous), and no
		// other spawn names an unresolved executable: a bare string or a variable alike.
		for (const [key, { sites }] of Object.entries(RESOLVED_ELSEWHERE)) {
			expect({ key, sites: counts.get(key) ?? 0 }).toEqual({ key, sites });
		}
		expect(
			unresolved.filter(({ key }) => !(key in RESOLVED_ELSEWHERE)).map(({ site }) => site),
		).toEqual([]);
	});
});
