import ts from 'typescript';

import { tokenizeShell } from '../../../shared/src/agent/tools/shell-policy-tokens.ts';
import { CREDENTIAL_PATHS } from '../../../shared/src/lib/credential-paths.ts';
import { valueMatches } from './config-projection-output.ts';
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

/** The script of `bun -e '<script>'` or `node -e '<script>'` run alone, or undefined. */
function soleInlineScript(command: string): string | undefined {
	const tokens = tokenizeShell(command.trim());
	if (tokens.length !== 3 || tokens.some((token) => token.gap.trim() !== '')) return undefined;
	const program = tokens[0]!.text
		.toLowerCase()
		.split(/[/\\]/)
		.at(-1)!
		.replace(/\.exe$/, '');
	if (!['bun', 'node'].includes(program) || tokens[1]!.text !== '-e') return undefined;
	// Wholly quoted and last: nothing after it can redirect or chain, and a double-quoted script with
	// `$` or a backquote would expand before the program saw it.
	const script = tokens[2]!;
	if (script.unquoted !== '\u0002' || !/['"]$/.test(command.trim())) return undefined;
	if (command.trim().endsWith('"') && /[$`]/.test(script.text)) return undefined;
	return script.text;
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

/** `JSON.parse(<a read of the config file>)`: the call's text names only the user config. */
function isConfigParse(node: ts.Expression): boolean {
	let current = node;
	while (ts.isAwaitExpression(current) || ts.isParenthesizedExpression(current))
		current = current.expression;
	return (
		ts.isCallExpression(current) &&
		current.expression.getText() === 'JSON.parse' &&
		current.arguments.length === 1 &&
		namesOnlyTheUserConfig(current.arguments[0]!.getText())
	);
}

/** The single projection a script prints, or undefined when the script does anything else. */
export function scriptProjection(script: string): Projection | undefined {
	const source = ts.createSourceFile(
		'inline.ts',
		script,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS,
	);
	const bound = new Map<string, string[]>();
	let printed: Projection | undefined;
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
		if (stringify.arguments.length === 0 || stringify.arguments.length > 3) return undefined;
		printed = projectionOf(stringify.arguments[0]!, bound);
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
	const projection = scriptProjection(script);
	if (!projection) return false;
	let value: unknown;
	try {
		value = JSON.parse(output.trim());
	} catch {
		return false;
	}
	return valueMatches(projection, value);
}
