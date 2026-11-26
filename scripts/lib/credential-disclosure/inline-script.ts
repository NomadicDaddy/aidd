import ts from 'typescript';

import {
	QUOTED_SPAN,
	restoreProtectedDollars,
	shellSyntaxProblem,
	tokenizeShell,
} from '../../../shared/src/agent/tools/shell-policy-tokens.ts';

const RUNTIMES = new Set(['bun', 'bun.exe', 'node', 'node.exe']);

/** The script of a direct `bun -e` or `node -e` invocation with one quoted operand. */
export function soleInlineScript(command: string): string | undefined {
	const trimmed = command.trim();
	if (shellSyntaxProblem(trimmed) !== null) return undefined;
	const tokens = tokenizeShell(trimmed);
	// A line break would end the invocation and start another.
	if (tokens.length !== 3 || tokens[0]!.gap !== '') return undefined;
	if (tokens.slice(1).some((token) => !/^[ \t]+$/.test(token.gap))) return undefined;
	// The bare runtime as it is found on PATH. POSIX resolves names case-sensitively.
	if (!RUNTIMES.has(tokens[0]!.text) || tokens[1]!.text !== '-e') return undefined;
	// A double-quoted script with `$` or a backquote may be expanded by the shell.
	const script = tokens[2]!;
	if (script.unquoted !== QUOTED_SPAN || !/['"]$/.test(trimmed)) return undefined;
	if (trimmed.endsWith('"') && /[$`]/.test(script.text)) return undefined;
	return restoreProtectedDollars(script.text);
}

/** A script whose grammar the parser understood without recovery. */
export function parseInlineSource(script: string): ts.SourceFile | undefined {
	const source = ts.createSourceFile(
		'inline.ts',
		script,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS,
	);
	const diagnostics = (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
	return diagnostics?.length === 0 ? source : undefined;
}
