import ts from 'typescript';

import { CREDENTIAL_PATHS } from '../../../shared/src/lib/credential-paths.ts';
import { valueMatches } from './config-projection-output.ts';
import { isConfigPath, isConfigReadExpression } from './config-read.ts';
import { type PrintableNode, printableNodeAt } from './config-schema-paths.ts';
import { type InlineScript, parseInlineSource, soleInlineScript } from './inline-script.ts';
import { withoutWrappers } from './path-bindings.ts';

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

/**
 * `JSON.parse(<a reviewed read of the config file>)` (config-read.ts), nothing looser. Syntax that
 * leaves the parsed value unchanged, such as `as Config`, may wrap it.
 */
function isConfigParse(node: ts.Expression, configPaths: ReadonlySet<string>): boolean {
	const current = withoutWrappers(node);
	return (
		ts.isCallExpression(current) &&
		current.expression.getText() === 'JSON.parse' &&
		current.arguments.length === 1 &&
		isConfigReadExpression(current.arguments[0]!, configPaths)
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
export function scriptProjection(script: InlineScript): PrintedProjection | undefined {
	const source = parseInlineSource(script);
	if (!source) return undefined;
	const bound = new Map<string, string[]>();
	// Names bound to exactly the config path, which a later read may use in its place. Only
	// declarations and console.log calls are accepted here, so such a name is never reassigned.
	const configPaths = new Set<string>();
	let printed: PrintedProjection | undefined;
	let prints = 0;
	for (const statement of source.statements) {
		if (ts.isVariableStatement(statement)) {
			for (const declaration of statement.declarationList.declarations) {
				if (!ts.isIdentifier(declaration.name) || !declaration.initializer)
					return undefined;
				const name = declaration.name.text;
				// A name declared twice could be read as either binding.
				if (bound.has(name) || configPaths.has(name)) return undefined;
				if (isConfigPath(declaration.initializer)) {
					configPaths.add(name);
					continue;
				}
				const path = isConfigParse(declaration.initializer, configPaths)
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
	if (script === undefined || !script.text.includes('JSON.parse')) return false;
	// The parsed projection proves the config path even when its segments appear separately.
	if (
		CREDENTIAL_PATHS.some(
			({ label, pattern }) => label !== 'aidd user config' && pattern.test(script.text),
		)
	)
		return false;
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
