import type { DirectorOutput } from 'aidd-shared';

import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { FleetSummary } from './types.ts';

/**
 * The fleet summary as a CLI Director agent reads it: numbered text pages, each small enough for
 * every supported CLI to show whole.
 *
 * One read of the summary used to be the contract, and at about 590 KB no CLI showed it whole:
 * Codex cuts a tool's output to about 10k tokens, Claude Read cuts lines at 2,000 characters, and
 * the opencode family at 2,000 lines or 50 KB. A cycle that saw ranks 1 to 15 reported on the
 * fleet as if it had seen all of them. So the agent gets the summary in pages under the smallest
 * of those limits, and each page carries a random token that its output must echo in order.
 * Tokens are checked against hashes the agent is never pointed at, so coverage is what was read,
 * not what was claimed.
 *
 * The canonical `<cycleId>-fleet-summary.json` is still written unchanged; this is a view of it.
 */

/** Smallest of the supported CLIs' visible-read limits, with headroom. */
export const PAGE_MAX_BYTES = 16 * 1024;
export const PAGE_MAX_LINES = 400;
export const LINE_MAX_CHARS = 1000;

const CONTINUES = ' ⟶';
const CONTINUED = '⟶ ';

export interface AgentInputFiles {
	checkPath: string;
	indexPath: string;
	pagePaths: string[];
}

interface CoverageCheck {
	/** sha256 of each page's token, in page order. */
	tokenHashes: string[];
}

interface AgentInputPaths {
	checkPath: string;
	indexPath: string;
	pagePath: (page: number) => string;
}

function agentInputPaths(cycleDir: string, cycleId: string): AgentInputPaths {
	return {
		checkPath: join(cycleDir, `${cycleId}-input-check.json`),
		indexPath: join(cycleDir, `${cycleId}-input-index.txt`),
		pagePath: (page: number) =>
			join(cycleDir, `${cycleId}-input-${String(page).padStart(3, '0')}.txt`),
	};
}

/**
 * The summary minus what the agent already has elsewhere: each work item's `evidence.profile` and
 * `evidence.artifact` repeat its project's entry in `projects[]`, and its `evidence.top` is dropped
 * when it is the same list as one of that project's `backlog.<bucket>.top`. `artifactCheck.artifacts`
 * is cut to the artifacts that need attention, in the short form the prompt documents, because
 * cycles name those files in their suggestions; fresh ones are only counted in `summary`. Nothing
 * else is removed: every rank, every project and every other documented field stays.
 * @param summary The cycle's canonical fleet summary; it is not modified.
 * @returns A copy trimmed as above.
 */
export function directorAgentView(summary: FleetSummary): FleetSummary {
	const view = structuredClone(summary);
	const backlogTops = new Map<string, Set<string>>(
		view.projects.map((project): [string, Set<string>] => [
			project.slug,
			new Set(
				Object.values(project.backlog as unknown as Record<string, { top?: unknown }>)
					.filter((bucket) => bucket && Array.isArray(bucket.top))
					.map((bucket) => JSON.stringify(bucket.top)),
			),
		]),
	);
	for (const project of view.projects) trimArtifactCheck(project);
	for (const work of view.prioritizedWork) {
		delete work.evidence['profile'];
		delete work.evidence['artifact'];
		const top = work.evidence['top'];
		if (top !== undefined && backlogTops.get(work.projectId)?.has(JSON.stringify(top))) {
			delete work.evidence['top'];
		}
	}
	return view;
}

/**
 * Cuts a project's `artifactCheck.artifacts`, in place, to the ones that need attention, in the
 * short form the prompt documents.
 * @param project One project of the agent view.
 */
function trimArtifactCheck(project: FleetSummary['projects'][number]): void {
	const check = project.artifactCheck as null | Record<string, unknown> | undefined;
	if (!check || typeof check !== 'object' || !Array.isArray(check['artifacts'])) return;
	check['artifacts'] = (check['artifacts'] as Record<string, unknown>[])
		.filter((artifact) => artifact['exists'] === false || artifact['freshness'] !== 'fresh')
		.map((artifact) => ({
			ageDays: artifact['ageDays'] ?? null,
			freshness: artifact['exists'] === false ? 'missing' : artifact['freshness'],
			label: artifact['label'],
			severity: artifact['severity'],
		}));
}

/**
 * One line for the header, then one per work item and one per project, each wrapped short.
 * @param view The agent view from directorAgentView.
 * @returns The lines, in summary order, none longer than LINE_MAX_CHARS.
 */
export function agentInputLines(view: FleetSummary): string[] {
	const { prioritizedWork, projects, ...header } = view;
	const elements = [
		`HEADER ${JSON.stringify(header)}`,
		...prioritizedWork.map((work) => `WORK ${JSON.stringify(work)}`),
		...projects.map((project) => `PROJECT ${JSON.stringify(project)}`),
	];
	return elements.flatMap(wrapLine);
}

function wrapLine(line: string): string[] {
	if (line.length <= LINE_MAX_CHARS) return [line];
	const width = LINE_MAX_CHARS - CONTINUES.length - CONTINUED.length;
	const pieces: string[] = [];
	let start = 0;
	while (start < line.length) {
		let end = Math.min(start + width, line.length);
		// Never end a piece between the two halves of a surrogate pair: written alone, each half
		// becomes U+FFFD and the character is lost on the way to the agent.
		if (end < line.length && isHighSurrogate(line.charCodeAt(end - 1))) end -= 1;
		const head = start === 0 ? '' : CONTINUED;
		const tail = end < line.length ? CONTINUES : '';
		pieces.push(`${head}${line.slice(start, end)}${tail}`);
		start = end;
	}
	return pieces;
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Cut the lines into pages, leaving room for each page's header line.
 * @param lines The lines from agentInputLines.
 * @returns The pages, each within PAGE_MAX_LINES and PAGE_MAX_BYTES with its header.
 */
export function paginate(lines: string[]): string[][] {
	const pages: string[][] = [];
	let current: string[] = [];
	let bytes = 0;
	const headerBytes = 64;
	for (const line of lines) {
		const size = Buffer.byteLength(line, 'utf8') + 1;
		const full =
			current.length + 1 >= PAGE_MAX_LINES || bytes + size + headerBytes > PAGE_MAX_BYTES;
		if (current.length > 0 && full) {
			pages.push(current);
			current = [];
			bytes = 0;
		}
		current.push(line);
		bytes += size;
	}
	if (current.length > 0) pages.push(current);
	return pages;
}

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/**
 * Write the pages, the agent-facing index and the check file for one cycle.
 * @param cycleDir The cycle artifact folder.
 * @param cycleId The cycle, which names every file so no cycle reads another's pages.
 * @param summary The cycle's canonical fleet summary.
 * @returns The paths written; the index is what the agent is pointed at.
 */
export async function writeAgentInput(
	cycleDir: string,
	cycleId: string,
	summary: FleetSummary,
): Promise<AgentInputFiles> {
	const paths = agentInputPaths(cycleDir, cycleId);
	const pages = paginate(agentInputLines(directorAgentView(summary)));
	const tokens = pages.map(() => randomBytes(6).toString('hex'));
	const pagePaths = pages.map((_, index) => paths.pagePath(index + 1));
	await Promise.all(
		pages.map((lines, index) => {
			const header = `PAGE ${String(index + 1)}/${String(pages.length)} TOKEN ${tokens[index] ?? ''}`;
			return writeFile(pagePaths[index] ?? '', `${[header, ...lines].join('\n')}\n`);
		}),
	);
	const index = [
		`The fleet summary is in ${String(pages.length)} pages. Read every page, in this order:`,
		...pagePaths,
	].join('\n');
	await writeFile(paths.indexPath, `${index}\n`);
	const check: CoverageCheck = { tokenHashes: tokens.map(hashToken) };
	await writeFile(paths.checkPath, `${JSON.stringify(check)}\n`);
	return { checkPath: paths.checkPath, indexPath: paths.indexPath, pagePaths };
}

/**
 * Whether the output proves the agent read every page: its `coverage.pageTokens` must be exactly
 * the cycle's tokens, in page order. Null when the cycle wrote no pages (one from before paging),
 * since there is nothing to check against.
 * @param cycleDir The cycle artifact folder.
 * @param cycleId The cycle whose check file to read.
 * @param output The parsed agent output, if any.
 * @returns pages_complete, pages_partial, or null without a check file.
 */
export async function evaluateCoverage(
	cycleDir: string,
	cycleId: string,
	output: DirectorOutput | undefined,
): Promise<'pages_complete' | 'pages_partial' | null> {
	let check: CoverageCheck;
	try {
		check = JSON.parse(
			await readFile(agentInputPaths(cycleDir, cycleId).checkPath, 'utf8'),
		) as CoverageCheck;
	} catch {
		return null;
	}
	const reported = output?.coverage?.pageTokens;
	const complete =
		Array.isArray(reported) &&
		reported.length === check.tokenHashes.length &&
		reported.every(
			(token, index) =>
				typeof token === 'string' && hashToken(token.trim()) === check.tokenHashes[index],
		);
	return complete ? 'pages_complete' : 'pages_partial';
}
