import ts from 'typescript';

/**
 * What one inline script assigns to the names it may read a path through (record
 * remediation-20261126-credential-disclosure-misses-variable-bound-join). The scanner never runs the
 * script, so it ties a name to one value only when straight-line code makes that certain, and fails
 * closed otherwise: an untied name reports every value it could hold.
 *
 * A name is tied at a read when every assignment to it is a top-level statement (a declaration or a
 * plain `name = value`), nothing else can give it a value (a parameter, an import, a destructuring,
 * a catch or loop variable, a compound assignment, `++` or `--`, a function or class of that name),
 * the script has no `eval` or `with`, and the read is outside every function. Its value is then the
 * last such assignment before the read. Same-named bindings in different scopes count as one name,
 * which can only make a name untied.
 */
export interface PathBindings {
	/** Set when the script can change any name in ways the scanner cannot see. */
	everythingOpaque: boolean;
	facts: ReadonlyMap<string, NameFacts>;
}

/** What a name's assignments and other sources say about it. */
interface NameFacts {
	assignments: { pos: number; topLevel: boolean; value: ts.Expression }[];
	opaque: boolean;
}

/** What a read through an identifier can see. */
export interface ResolvedPath {
	/** The one value the read sees, when the name is tied there. */
	tied: ts.Expression | undefined;
	/** Every value the scanner can read for the name, followed through other names. */
	values: ts.Expression[];
}

const MAX_DEPTH = 8;

function isTopLevel(statement: ts.Node): boolean {
	return ts.isSourceFile(statement.parent);
}

function isCompoundAssignment(kind: ts.SyntaxKind): boolean {
	return (
		kind >= ts.SyntaxKind.FirstCompoundAssignment &&
		kind <= ts.SyntaxKind.LastCompoundAssignment
	);
}

/** `&&=`, `||=` and `??=`, which can assign their right-hand side whole. */
const LOGICAL_ASSIGNMENTS = new Set([
	ts.SyntaxKind.AmpersandAmpersandEqualsToken,
	ts.SyntaxKind.BarBarEqualsToken,
	ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Records one variable declaration: a value when it has one, or an opaque source. */
function declare(declaration: ts.VariableDeclaration, facts: NameFacts): void {
	const list = declaration.parent;
	const statement = ts.isVariableDeclarationList(list) ? list.parent : undefined;
	// A catch variable has no list, and a for-in or for-of variable takes its values from the loop.
	if (!statement || ts.isForInStatement(statement) || ts.isForOfStatement(statement)) {
		facts.opaque = true;
		return;
	}
	if (!declaration.initializer) return;
	facts.assignments.push({
		pos: declaration.getStart(),
		topLevel: ts.isVariableStatement(statement) && isTopLevel(statement),
		value: declaration.initializer,
	});
}

/**
 * An expression with every wrapper that leaves its value unchanged removed: parentheses, `p!`,
 * `p as T`, `p satisfies T` and `<T>p`. An assignment target wrapped this way still denotes the same
 * binding (Morticia #67737), and a read's path or a bound value wrapped this way is the same path
 * (remediation-20261126-credential-disclosure-misses-wrapped-read-arguments, Morticia #67788).
 */
export function withoutWrappers(node: ts.Expression): ts.Expression {
	let current = node;
	while (
		ts.isParenthesizedExpression(current) ||
		ts.isNonNullExpression(current) ||
		ts.isAsExpression(current) ||
		ts.isSatisfiesExpression(current) ||
		ts.isTypeAssertionExpression(current)
	)
		current = current.expression;
	return current;
}

/** Marks every identifier inside a destructuring assignment's target as opaque. */
function opaqueTargets(node: ts.Node, fact: (name: string) => NameFacts): void {
	if (ts.isIdentifier(node)) fact(node.text).opaque = true;
	ts.forEachChild(node, (child) => opaqueTargets(child, fact));
}

/** Collects what every name in `source` is assigned, and what makes a name opaque. */
export function pathBindings(source: ts.SourceFile): PathBindings {
	const facts = new Map<string, NameFacts>();
	let everythingOpaque = false;
	const fact = (name: string): NameFacts => {
		const known = facts.get(name);
		if (known) return known;
		const created: NameFacts = { assignments: [], opaque: false };
		facts.set(name, created);
		return created;
	};
	const opaqueName = (name: ts.Node | undefined) => {
		if (name && ts.isIdentifier(name)) fact(name.text).opaque = true;
	};
	function visit(node: ts.Node): void {
		if (ts.isWithStatement(node) || (ts.isIdentifier(node) && node.text === 'eval'))
			everythingOpaque = true;
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
			declare(node, fact(node.name.text));
		else if (ts.isBindingElement(node) || ts.isParameter(node)) opaqueName(node.name);
		else if (
			ts.isImportClause(node) ||
			ts.isImportSpecifier(node) ||
			ts.isNamespaceImport(node)
		)
			opaqueName(node.name);
		else if (ts.isImportEqualsDeclaration(node)) opaqueName(node.name);
		else if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node))
			opaqueName(node.name);
		else if (ts.isBinaryExpression(node)) {
			const kind = node.operatorToken.kind;
			// `(p) = v`, `p! = v` and `(p as T) = v` assign p as `p = v` does, so the target is
			// judged without its wrappers (Roger #67705, Morticia #67706, #67737).
			const target = withoutWrappers(node.left);
			if (kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(target)) {
				fact(target.text).assignments.push({
					pos: node.getStart(),
					topLevel: ts.isExpressionStatement(node.parent) && isTopLevel(node.parent),
					value: node.right,
				});
			} else if (kind === ts.SyntaxKind.EqualsToken) opaqueTargets(target, fact);
			else if (isCompoundAssignment(kind)) {
				opaqueName(target);
				// A logical assignment may leave the name as it was or give it the whole right-hand
				// side, so that side is a value the name can hold, and the name stays untied (Roger
				// #67544, Morticia #67560).
				if (LOGICAL_ASSIGNMENTS.has(kind) && ts.isIdentifier(target))
					fact(target.text).assignments.push({
						pos: node.getStart(),
						topLevel: false,
						value: node.right,
					});
			}
		} else if (
			(ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
			(node.operator === ts.SyntaxKind.PlusPlusToken ||
				node.operator === ts.SyntaxKind.MinusMinusToken)
		)
			opaqueName(withoutWrappers(node.operand));
		ts.forEachChild(node, visit);
	}
	visit(source);
	return { everythingOpaque, facts };
}

/** The values an expression can be: each side of a conditional or a `??`, `||` or `&&` chain. */
function alternatives(node: ts.Expression): ts.Expression[] {
	const current = withoutWrappers(node);
	if (ts.isConditionalExpression(current))
		return [...alternatives(current.whenTrue), ...alternatives(current.whenFalse)];
	if (
		ts.isBinaryExpression(current) &&
		[
			ts.SyntaxKind.AmpersandAmpersandToken,
			ts.SyntaxKind.BarBarToken,
			ts.SyntaxKind.QuestionQuestionToken,
		].includes(current.operatorToken.kind)
	)
		return [...alternatives(current.left), ...alternatives(current.right)];
	return [current];
}

function insideFunction(node: ts.Node): boolean {
	for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
		if (ts.isFunctionLike(current)) return true;
	}
	return false;
}

/**
 * What a read through `id` sees: the one value it is tied to, when it is, and every value the
 * scanner can read for it either way. Names are followed through other names, up to a depth.
 */
export function resolvePath(
	bindings: PathBindings,
	id: ts.Identifier,
	depth = 0,
	seen: ReadonlySet<string> = new Set(),
): ResolvedPath {
	const facts = bindings.facts.get(id.text);
	if (!facts || depth > MAX_DEPTH || seen.has(id.text)) return { tied: undefined, values: [] };
	const next = new Set([...seen, id.text]);
	const values: ts.Expression[] = [];
	for (const { value } of facts.assignments) {
		for (const option of alternatives(value)) {
			if (ts.isIdentifier(option))
				values.push(...resolvePath(bindings, option, depth + 1, next).values);
			else values.push(option);
		}
	}
	const certain =
		!bindings.everythingOpaque &&
		!facts.opaque &&
		facts.assignments.every((assignment) => assignment.topLevel) &&
		!insideFunction(id);
	const before = facts.assignments.filter((assignment) => assignment.pos < id.getStart());
	const last = certain ? before.at(-1) : undefined;
	const options = last ? alternatives(last.value) : [];
	if (options.length !== 1) return { tied: undefined, values };
	const [only] = options as [ts.Expression];
	const tied = ts.isIdentifier(only) ? resolvePath(bindings, only, depth + 1, next).tied : only;
	return { tied, values };
}
