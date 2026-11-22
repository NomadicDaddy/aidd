import ts from 'typescript';

import {
	restoreProtectedDollars,
	shellSyntaxProblem,
	tokenizeShell,
} from '../../../shared/src/agent/tools/shell-policy-tokens.ts';
import { CREDENTIAL_PATHS } from '../../../shared/src/lib/credential-paths.ts';
import { valueMatches } from './config-projection-output.ts';
import { isConfigReadExpression } from './config-read.ts';
import { type PrintableNode, printableNodeAt } from './config-schema-paths.ts';

/**
 * A config inspection that printed nothing secret (credential-disclosure-judges-printed-output,
 * design agreed with Roger #62795 and Morticia #62796). It is recognized from the script, never from
 * the output's shape: a single `bun -e` or `node -e` whose script parses ~/.aidd/config.json and
 * prints `JSON.stringify` of a direct projection of it. Each printed value is then checked at the
 * schema path the script projected. Paths are never printable here, since the gate has no trusted
 * roots of its own, so a printed path keeps the read flagged.
 */
export type Projection =
	| { fields: ReadonlyMap<string, Projection>; kind: 'object' }
	| { kind: 'keys'; node: { kind: 'object' } & PrintableNode }
	| { kind: 'leaf'; node: PrintableNode };

const RUNTIMES = new Set(['bun', 'bun.exe', 'node', 'node.exe']);

/** The script of `bun -e '<script>'` or `node -e '<script>'` run alone, or undefined. */
function soleInlineScript(command: string): string | undefined {
	// Shell grammar bash and the tokenizer could read differently is not recognized (Roger #62855).
	if (shellSyntaxProblem(command.trim()) !== null) return undefined;
	const tokens = tokenizeShell(command.trim());
	// Nothing before the first word, and spaces or tabs only between the words: a line break would end
	// the invocation and start another (Roger #62942).
	if (tokens.length !== 3 || tokens[0]!.gap !== '') return undefined;
	if (tokens.slice(1).some((token) => !/^[ \t]+$/.test(token.gap))) return undefined;
	// The bare runtime as it is found on PATH: a path-qualified executable that merely ends in bun or
	// node is not established to be that runtime (Roger #62942), and the names are matched exactly,
	// since POSIX resolves them case-sensitively (Roger #62979).
	if (!RUNTIMES.has(tokens[0]!.text) || tokens[1]!.text !== '-e') return undefined;
	// Wholly quoted and last: nothing after it can redirect or chain, and a double-quoted script with
	// `$` or a backquote would expand before the program saw it.
	const script = tokens[2]!;
	if (script.unquoted !== '\u0002' || !/['"]$/.test(command.trim())) return undefined;
	if (command.trim().endsWith('"') && /[$`]/.test(script.text)) return undefined;
	// A `$` inside single quotes is marked by the tokenizer; the program receives the literal `$`.
	return restoreProtectedDollars(script.text);
}

/** Whether the script names the aidd user config and no other credential. */
function namesOnlyTheUserConfig(script: string): boolean {
	const labels = new Set(
		CREDENTIAL_PATHS.filter(({ pattern }) => pattern.test(script)).map((p) => p.label),
	);
	return labels.size === 1 && labels.has('aidd user config');
}

/** The object keys a member chain reads from a known variable, or undefined. */
function chainPath(
	node: ts.Expression,
	bound: ReadonlyMap<string, string[]>,
): string[] | undefined {
	let current = node;
	while (ts.isParenthesizedExpression(current)) current = current.expression;
	// `w ?? {}` reads the same object as `w`; anything else on the right is a value of its own.
	if (
		ts.isBinaryExpression(current) &&
		current.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
		ts.isObjectLiteralExpression(current.right) &&
		current.right.properties.length === 0
	)
		return chainPath(current.left, bound);
	if (ts.isIdentifier(current)) return bound.get(current.text);
	if (ts.isPropertyAccessExpression(current)) {
		const base = chainPath(current.expression, bound);
		return base ? [...base, current.name.text] : undefined;
	}
	return undefined;
}

/** What a printed expression projects from the config, or undefined when it is anything else. */
function projectionOf(
	node: ts.Expression,
	bound: ReadonlyMap<string, string[]>,
): Projection | undefined {
	if (
		ts.isCallExpression(node) &&
		node.expression.getText() === 'Object.keys' &&
		node.arguments.length === 1
	) {
		const path = chainPath(node.arguments[0]!, bound);
		const target = path ? printableNodeAt(path) : undefined;
		return target?.kind === 'object' ? { kind: 'keys', node: target } : undefined;
	}
	if (ts.isObjectLiteralExpression(node)) {
		const fields = new Map<string, Projection>();
		for (const property of node.properties) {
			if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name))
				return undefined;
			const field = projectionOf(property.initializer, bound);
			// Each member sits under its own schema key, so a printed name can't relabel a value.
			const source = ts.isCallExpression(property.initializer)
				? property.initializer.arguments[0]
				: property.initializer;
			const path = source ? chainPath(source, bound) : undefined;
			if (!field || path?.at(-1) !== property.name.text) return undefined;
			fields.set(property.name.text, field);
		}
		return fields.size > 0 ? { fields, kind: 'object' } : undefined;
	}
	const path = chainPath(node, bound);
	const leaf = path ? printableNodeAt(path) : undefined;
	return leaf && leaf.kind !== 'object' ? { kind: 'leaf', node: leaf } : undefined;
}

/** `JSON.parse(<a reviewed read of the config file>)` (config-read.ts), nothing looser. */
function isConfigParse(node: ts.Expression): boolean {
	let current = node;
	while (ts.isParenthesizedExpression(current)) current = current.expression;
	return (
		ts.isCallExpression(current) &&
		current.expression.getText() === 'JSON.parse' &&
		current.arguments.length === 1 &&
		isConfigReadExpression(current.arguments[0]!)
	);
}

/**
 * The indentation a `JSON.stringify` call prints with: none, or `(E, null, N)` with a small number
 * or a whitespace string. Any other second or third argument could change what is printed, so the
 * call is not recognized (Roger #62855).
 */
function stringifySpace(
	call: ts.CallExpression,
): { space: number | string | undefined } | undefined {
	if (call.arguments.length === 1) return { space: undefined };
	if (call.arguments.length !== 3 || call.arguments[1]!.kind !== ts.SyntaxKind.NullKeyword)
		return undefined;
	const space = call.arguments[2]!;
	if (ts.isNumericLiteral(space) && Number(space.text) <= 10)
		return { space: Number(space.text) };
	if (ts.isStringLiteral(space) && /^[ \t]{0,10}$/.test(space.text)) return { space: space.text };
	return undefined;
}

/** What a recognized script prints: the projection and the indentation it is printed with. */
export interface PrintedProjection {
	projection: Projection;
	space: number | string | undefined;
}

/** The single projection a script prints, or undefined when the script does anything else. */
export function scriptProjection(script: string): PrintedProjection | undefined {
	const source = ts.createSourceFile(
		'inline.ts',
		script,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS,
	);
	// Grammar the parser had to recover from is uncertain, so it is not recognized.
	const diagnostics = (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
	if (diagnostics === undefined || diagnostics.length > 0) return undefined;
	const bound = new Map<string, string[]>();
	let printed: PrintedProjection | undefined;
	let prints = 0;
	for (const statement of source.statements) {
		if (ts.isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				if (!ts.isIdentifier(declaration.name) || !declaration.initializer)
					return undefined;
				const path = isConfigParse(declaration.initializer)
					? []
					: chainPath(declaration.initializer, bound);
				if (!path) return undefined;
				bound.set(declaration.name.text, path);
			}
			continue;
		}
		if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression))
			return undefined;
		const log = statement.expression;
		const stringify = log.arguments[0];
		if (log.expression.getText() !== 'console.log' || log.arguments.length !== 1)
			return undefined;
		if (
			!stringify ||
			!ts.isCallExpression(stringify) ||
			stringify.expression.getText() !== 'JSON.stringify'
		)
			return undefined;
		// The signature first: a zero-argument JSON.stringify() parses cleanly and has nothing to
		// project, so it must be refused before its argument is read (Roger #62887).
		const format = stringifySpace(stringify);
		const subject = stringify.arguments[0];
		if (!format || !subject) return undefined;
		const projection = projectionOf(subject, bound);
		if (!projection) return undefined;
		printed = { projection, space: format.space };
		prints++;
	}
	return prints === 1 && [...bound.values()].some((path) => path.length === 0)
		? printed
		: undefined;
}

/**
 * Whether a command is a recognized config inspection whose complete output is exactly what its
 * projection allows. Anything less certain keeps the command's ordinary verdict.
 * @param command The raw command.
 * @param output What it returned.
 * @returns True only when nothing secret can have been printed.
 */
export function isConfigProjection(command: string, output: unknown): boolean {
	if (typeof output !== 'string') return false;
	const script = soleInlineScript(command);
	if (script === undefined || !namesOnlyTheUserConfig(script)) return false;
	const printed = scriptProjection(script);
	if (!printed) return false;
	const text = output.trim();
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return false;
	}
	// Lossless: the output must be exactly what JSON.stringify prints for the value it parses to,
	// so a duplicate member JSON.parse discarded, or any extra text, cannot escape review (#62855).
	if (JSON.stringify(value, null, printed.space) !== text) return false;
	return valueMatches(printed.projection, value);
}
