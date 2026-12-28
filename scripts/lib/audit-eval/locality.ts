import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import type { AuditEvalCatalog, AuditEvalSite, AuditEvalSymbolSpan } from '../benchmark/types.ts';

export interface AuditEvalLocality {
	spans: readonly AuditEvalSymbolSpan[];
	workspaceDir?: string;
}

function normalize(value: string): string {
	return value.replaceAll('\\', '/').toLowerCase();
}

function functionSpans(file: string, source: string): AuditEvalSymbolSpan[] {
	const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const spans: AuditEvalSymbolSpan[] = [];
	function visit(node: ts.Node): void {
		if (ts.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined) {
			spans.push({
				endLine: parsed.getLineAndCharacterOfPosition(node.end - 1).line + 1,
				file,
				startLine: parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1,
				symbol: node.name.text,
			});
		}
		ts.forEachChild(node, visit);
	}
	visit(parsed);
	return spans;
}

function fixtureSpans(fixtureDir: string, file: string): AuditEvalSymbolSpan[] {
	try {
		const root = realpathSync(fixtureDir);
		const target = realpathSync(path.resolve(root, file));
		const relative = path.relative(root, target);
		if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
			return [];
		return functionSpans(file, readFileSync(target, 'utf8'));
	} catch {
		return [];
	}
}

/** Resolve only unique function declarations. Missing or ambiguous symbols keep identifier-only
 * matching. Call before executing the agent, never against its potentially edited checkout. */
export function resolveAuditSymbolSpans(
	fixtureDir: string,
	catalog: AuditEvalCatalog | undefined,
): AuditEvalSymbolSpan[] {
	if (catalog === undefined) return [];
	const sites = [...catalog.defects, ...catalog.decoys];
	return sites.flatMap((site) => {
		if (site.symbol === undefined) return [];
		const matches = fixtureSpans(fixtureDir, site.file).filter(
			(span) => span.symbol === site.symbol,
		);
		return matches.length === 1 ? matches : [];
	});
}

/** A cited path as the workspace names it, so an absolute path outside the workspace stays apart. */
function workspacePath(file: string, workspaceDir?: string): string {
	return normalize(
		path.isAbsolute(file) && workspaceDir !== undefined
			? path.relative(workspaceDir, file)
			: path.normalize(file.replaceAll('\\', '/')),
	);
}

function inSpan(line: number, span: AuditEvalSymbolSpan): boolean {
	return line >= span.startLine && line <= span.endLine;
}

const FILE_PATH = String.raw`(?:[A-Za-z]:)?[\\/]{0,2}(?:[\w.@+-]+[\\/])*[\w.@+-]+\.`;
const FILE_CITATION = new RegExp(`(${FILE_PATH}[A-Za-z0-9]+):(\\d{1,6})\\b`, 'g');
const SOURCE_FILE = new RegExp(`${FILE_PATH}[cm]?[jt]sx?\\b`, 'gi');
// Every number joined to the first, however it is written: "6-8", "6 to 80", "7, 9 and 40". A run of
// dots is one joiner as a whole (no dot may follow it), so a long one can't be split up in many ways.
const JOINER = String.raw`(?:[\p{Pd}\u2212,;/&…]|\.{2,}(?!\.)|(?:up\s+)?to|through|thru|until|till|and|or)`;
const BARE_LINES = new RegExp(
	String.raw`\blines?\s+(\d+(?:\s*(?:${JOINER}\s*)+(?:lines?\s+)?\d+)*)`,
	'giu',
);

/** True when every source file the finding names is the span's, by its path or its bare name. */
function namesOnlySpanFile(
	finding: { files: readonly string[]; text: string },
	span: AuditEvalSymbolSpan,
	workspaceDir?: string,
): boolean {
	const expected = normalize(span.file);
	const named = [finding.text, ...finding.files].flatMap((text) => text.match(SOURCE_FILE) ?? []);
	return (
		named.length > 0 &&
		named.every((file) => {
			const cited = workspacePath(file, workspaceDir);
			return cited === expected || cited === path.posix.basename(expected);
		})
	);
}

/** Same-file citations inside the exact function span count without requiring its identifier. A
 * bare "line 7" or "lines 6-8" counts too when the finding names no other source file, since it can
 * then mean only this one, and only when every number given with it is inside. No line tolerance is
 * applied: neighboring functions and their decoys remain separate. */
export function citesAuditSymbol(
	finding: { files: readonly string[]; text: string },
	site: AuditEvalSite,
	locality: AuditEvalLocality | undefined,
): boolean {
	if (locality === undefined || site.symbol === undefined) return false;
	const matches = locality.spans.filter(
		(span) => normalize(span.file) === normalize(site.file) && span.symbol === site.symbol,
	);
	if (matches.length !== 1) return false;
	const span = matches[0]!;
	const cited = [...finding.text.matchAll(FILE_CITATION)].some(
		(citation) =>
			workspacePath(citation[1]!, locality.workspaceDir) === normalize(span.file) &&
			inSpan(Number(citation[2]), span),
	);
	if (cited) return true;
	if (!namesOnlySpanFile(finding, span, locality.workspaceDir)) return false;
	return [...finding.text.matchAll(BARE_LINES)].some((lines) =>
		(lines[1]!.match(/\d+/gu) ?? []).every((line) => inSpan(Number(line), span)),
	);
}
