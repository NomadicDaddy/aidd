import { posix, win32 } from 'node:path';
import ts from 'typescript';

import { credentialLabel } from '../../../shared/src/lib/credential-paths.ts';
import { parseInlineSource, soleInlineScript } from './inline-script.ts';
import { pathBindings, type PathBindings, resolvePath, withoutWrappers } from './path-bindings.ts';

/**
 * The reviewed reads of ~/.aidd/config.json a config projection may start from (Roger #62855): a
 * mention of the path is not a read, and any other call could run something. Accepted, and nothing
 * else:
 *
 * - `await Bun.file(PATH).text()`
 * - `readFileSync(PATH, 'utf8')`, also as `fs.readFileSync` or `require('fs').readFileSync`, with
 *   'utf8' or 'utf-8'
 *
 * where PATH is exactly the current user's config: one home-directory accessor, first, given as
 * `process.env.HOME`, `process.env.USERPROFILE`, `homedir()`, `os.homedir()` or
 * `require('os').homedir()`, followed by string literals that read exactly `/.aidd/config.json`,
 * joined by `+`, a template or `join(...)`. Only the portable `/` separator counts, since a
 * backslash is part of a POSIX file name (Roger #62979, #63001). Any of these may be wrapped in
 * syntax that leaves its value unchanged (parentheses, `!`, `as T`, `satisfies T`, `<T>`).
 */
const HOME_ACCESS = new Set([
	'homedir()',
	'os.homedir()',
	'process.env.HOME',
	'process.env.USERPROFILE',
	"require('os').homedir()",
	'require("os").homedir()',
]);
const READ_FILE = new Set([
	'fs.readFileSync',
	'readFileSync',
	"require('fs').readFileSync",
	'require("fs").readFileSync',
]);
const JOIN = new Set([
	'join',
	'path.join',
	"require('node:path').join",
	"require('path').join",
	'require("node:path").join',
	'require("path").join',
]);

/** A home-directory accessor, kept as a part of its own so its place in the path can be checked. */
const HOME = Symbol('home');
type PathPart = string | typeof HOME;

/**
 * The parts a path expression concatenates, in order, or undefined when any part is not allowed. A
 * part wrapped in syntax that leaves its value unchanged (withoutWrappers) is the part it wraps.
 */
function pathParts(wrapped: ts.Expression): PathPart[] | undefined {
	const node = withoutWrappers(wrapped);
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
	if (HOME_ACCESS.has(node.getText())) return [HOME];
	if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const left = pathParts(node.left);
		const right = pathParts(node.right);
		return left && right ? [...left, ...right] : undefined;
	}
	if (ts.isTemplateExpression(node)) {
		const parts: PathPart[] = [node.head.text];
		for (const span of node.templateSpans) {
			const inner = pathParts(span.expression);
			if (!inner) return undefined;
			parts.push(...inner, span.literal.text);
		}
		return parts;
	}
	if (ts.isCallExpression(node) && JOIN.has(node.expression.getText())) {
		const parts: PathPart[] = [];
		for (const [index, argument] of node.arguments.entries()) {
			const inner = pathParts(argument);
			if (!inner) return undefined;
			parts.push(...(index > 0 ? ['/'] : []), ...inner);
		}
		return parts;
	}
	return undefined;
}

/** The path operand of `Bun.file(PATH).text()`. The caller handles `await` when required. */
function bunTextPath(call: ts.CallExpression): ts.Expression | undefined {
	const callee = call.expression;
	if (
		call.arguments.length !== 0 ||
		!ts.isPropertyAccessExpression(callee) ||
		callee.name.text !== 'text'
	)
		return undefined;
	const file = withoutWrappers(callee.expression);
	return ts.isCallExpression(file) &&
		file.expression.getText() === 'Bun.file' &&
		file.arguments.length === 1
		? file.arguments[0]
		: undefined;
}

/**
 * The label for a read whose path is bound to a name the scanner cannot tie to one value, when a
 * value it can read for that name is a credential join. It is judged like any credential read and
 * never exempted as a config projection, so an ambiguous binding fails closed.
 */
export const UNRESOLVED_CREDENTIAL_PATH = 'unresolved credential path';

/**
 * Whether a path expression is the current user's config: exactly one home accessor, first, then
 * literals that read exactly /.aidd/config.json (the boundary agreed in #62798; Roger #62887 and
 * #62942, Morticia #62940). A literal-only path, a literal before the accessor, a repeated accessor
 * or another folder under home is not this inspection. Only the portable `/` separator counts: the
 * command's platform is not known, and on POSIX a backslash is part of a file name (Roger #62979).
 */
export function isConfigPath(node: ts.Expression): boolean {
	const parts = pathParts(node)?.filter((part) => part !== '');
	if (!parts || parts[0] !== HOME || parts.slice(1).includes(HOME)) return false;
	return (parts.slice(1) as string[]).join('') === '/.aidd/config.json';
}

/**
 * Whether an expression is one of the reviewed reads of the user config.
 * @param node The argument given to JSON.parse.
 * @param configPaths Names the caller has tied to exactly the config path, which count as that path.
 * @returns True only for the accepted forms.
 */
export function isConfigReadExpression(
	node: ts.Expression,
	configPaths: ReadonlySet<string> = new Set(),
): boolean {
	const isConfig = (wrapped: ts.Expression) => {
		const path = withoutWrappers(wrapped);
		return isConfigPath(path) || (ts.isIdentifier(path) && configPaths.has(path.text));
	};
	const current = withoutWrappers(node);
	if (ts.isAwaitExpression(current)) {
		const text = withoutWrappers(current.expression);
		const path = ts.isCallExpression(text) && bunTextPath(text);
		return path ? isConfig(path) : false;
	}
	if (!ts.isCallExpression(current) || !READ_FILE.has(current.expression.getText())) return false;
	const [path, encoding, ...rest] = current.arguments;
	return (
		rest.length === 0 &&
		path !== undefined &&
		isConfig(path) &&
		encoding !== undefined &&
		ts.isStringLiteral(encoding) &&
		['utf-8', 'utf8'].includes(encoding.text)
	);
}

/** The credential a join builds, without evaluating code or resolving the real home. */
function joinLabel(wrapped: ts.Expression): string | undefined {
	const path = withoutWrappers(wrapped);
	if (!ts.isCallExpression(path) || !JOIN.has(path.expression.getText())) return undefined;
	const segments: string[] = [];
	for (const argument of path.arguments) {
		const parts = pathParts(argument);
		if (!parts) return undefined;
		// Keep a separator before stores like .netrc, without using the scanner's own home.
		segments.push(parts.map((part) => (part === HOME ? '~' : part)).join(''));
	}
	// A retained command can originate on either platform. Match against the same store catalog.
	return credentialLabel(posix.join(...segments)) ?? credentialLabel(win32.join(...segments));
}

/**
 * Classify a read whose operand is a join, or a name bound to one (path-bindings.ts). A tied name
 * is labelled by its one value. An untied one is labelled UNRESOLVED_CREDENTIAL_PATH when any value
 * the scanner can read for it is a credential join, and stays unlabelled otherwise.
 */
function joinedReadLabel(call: ts.CallExpression, bindings: PathBindings): string | undefined {
	const operand = READ_FILE.has(call.expression.getText())
		? call.arguments[0]
		: bunTextPath(call);
	if (!operand) return undefined;
	const path = withoutWrappers(operand);
	if (!ts.isIdentifier(path)) return joinLabel(path);
	const { tied, values } = resolvePath(bindings, path);
	if (tied) return joinLabel(tied);
	return values.some((value) => joinLabel(value) !== undefined)
		? UNRESOLVED_CREDENTIAL_PATH
		: undefined;
}

/** Find a join-built credential read in an inline runtime command, without executing it. */
export function joinedReadCredentialLabel(command: string): string | undefined {
	if (!/\bjoin\s*\(/.test(command)) return undefined;
	const script = soleInlineScript(command);
	const source = script === undefined ? undefined : parseInlineSource(script);
	if (!source) return undefined;
	const bindings = pathBindings(source);
	function visit(node: ts.Node): string | undefined {
		return (
			(ts.isCallExpression(node) ? joinedReadLabel(node, bindings) : undefined) ??
			ts.forEachChild(node, visit)
		);
	}
	return visit(source);
}
