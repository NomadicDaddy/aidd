import ts from 'typescript';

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
 * backslash is part of a POSIX file name (Roger #62979, #63001).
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

/** A home-directory accessor, kept as a part of its own so its place in the path can be checked. */
const HOME = Symbol('home');
type PathPart = string | typeof HOME;

/** The parts a path expression concatenates, in order, or undefined when any part is not allowed. */
function pathParts(node: ts.Expression): PathPart[] | undefined {
	if (ts.isParenthesizedExpression(node)) return pathParts(node.expression);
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
	if (ts.isCallExpression(node) && ['join', 'path.join'].includes(node.expression.getText())) {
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

/**
 * Whether a path expression is the current user's config: exactly one home accessor, first, then
 * literals that read exactly /.aidd/config.json (the boundary agreed in #62798; Roger #62887 and
 * #62942, Morticia #62940). A literal-only path, a literal before the accessor, a repeated accessor
 * or another folder under home is not this inspection. Only the portable `/` separator counts: the
 * command's platform is not known, and on POSIX a backslash is part of a file name (Roger #62979).
 */
function isConfigPath(node: ts.Expression): boolean {
	const parts = pathParts(node)?.filter((part) => part !== '');
	if (!parts || parts[0] !== HOME || parts.slice(1).includes(HOME)) return false;
	return (parts.slice(1) as string[]).join('') === '/.aidd/config.json';
}

/**
 * Whether an expression is one of the reviewed reads of the user config.
 * @param node The argument given to JSON.parse.
 * @returns True only for the accepted forms.
 */
export function isConfigReadExpression(node: ts.Expression): boolean {
	let current = node;
	while (ts.isParenthesizedExpression(current)) current = current.expression;
	if (ts.isAwaitExpression(current)) {
		// await Bun.file(PATH).text()
		const call = current.expression;
		if (!ts.isCallExpression(call) || call.arguments.length !== 0) return false;
		const callee = call.expression;
		if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'text') return false;
		const file = callee.expression;
		return (
			ts.isCallExpression(file) &&
			file.expression.getText() === 'Bun.file' &&
			file.arguments.length === 1 &&
			isConfigPath(file.arguments[0]!)
		);
	}
	if (!ts.isCallExpression(current) || !READ_FILE.has(current.expression.getText())) return false;
	const [path, encoding, ...rest] = current.arguments;
	return (
		rest.length === 0 &&
		path !== undefined &&
		isConfigPath(path) &&
		encoding !== undefined &&
		ts.isStringLiteral(encoding) &&
		['utf-8', 'utf8'].includes(encoding.text)
	);
}
