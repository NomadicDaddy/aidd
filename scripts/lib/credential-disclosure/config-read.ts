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
 * where PATH is a `+` or template concatenation of string literals and the home directory, given as
 * `process.env.HOME`, `process.env.USERPROFILE`, `homedir()`, `os.homedir()` or
 * `require('os').homedir()`, or `join(...)` of those, and its literal text ends in
 * `.aidd/config.json` or `.aidd\config.json`.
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

/** The literal text a path expression contributes, or undefined when any part is not allowed. */
function pathText(node: ts.Expression): string | undefined {
	if (ts.isParenthesizedExpression(node)) return pathText(node.expression);
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
	if (HOME_ACCESS.has(node.getText())) return '';
	if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const left = pathText(node.left);
		const right = pathText(node.right);
		return left === undefined || right === undefined ? undefined : left + right;
	}
	if (ts.isTemplateExpression(node)) {
		let text = node.head.text;
		for (const span of node.templateSpans) {
			const part = pathText(span.expression);
			if (part === undefined) return undefined;
			text += part + span.literal.text;
		}
		return text;
	}
	if (ts.isCallExpression(node) && ['join', 'path.join'].includes(node.expression.getText())) {
		const parts = node.arguments.map((argument) => pathText(argument));
		return parts.some((part) => part === undefined) ? undefined : parts.join('/');
	}
	return undefined;
}

/** Whether a path expression reads the home directory through one of the accepted accessors. */
function usesHome(node: ts.Node): boolean {
	if (ts.isExpression(node) && HOME_ACCESS.has(node.getText())) return true;
	return ts.forEachChild(node, (child) => (usesHome(child) ? true : undefined)) ?? false;
}

/**
 * Whether a path expression is the current user's config: built only from allowed parts, derived
 * from the home directory (the boundary agreed in #62798, Roger #62887), and ending in
 * .aidd/config.json. A literal-only path, even to a config, is not this inspection.
 */
function isConfigPath(node: ts.Expression): boolean {
	const text = pathText(node)?.replaceAll('\\', '/');
	// Exactly <home>/.aidd/config.json: the accessor contributes no text, so the literals must be that.
	return text === '/.aidd/config.json' && usesHome(node);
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
