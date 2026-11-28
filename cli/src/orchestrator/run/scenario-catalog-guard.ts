import { metadataPath } from 'aidd-shared/metadata/paths';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';

// An agent edits `.aidd/testing-scenarios.md` directly, so the rule that a refresh keeps every
// existing scenario (refresh-project-artifacts step 5, testing-scenarios' augment mode) is enforced
// here rather than only requested. Artifact runs that rewrote the catalogue dropped named flags,
// values, exit codes and acceptance checks while still reporting a clean refresh (Steward #72805).
// A scenario may still be corrected or retired, but only with a "Corrected or retired" item in the
// run's `.aidd/CHANGELOG.md` entry that names its old number and the source reason.

export const scenarioCatalogRestoredMarker = 'scenario_catalog_restored:';

const CATALOG = 'testing-scenarios.md';
const CHANGELOG = 'CHANGELOG.md';

export interface ScenarioCatalogSnapshot {
	catalog: null | string;
	changelog: null | string;
}

export interface ScenarioLoss {
	kind: 'narrowed' | 'omitted';
	/** Backticked values the old scenario named that appear nowhere in the new catalogue. */
	lostValues: string[];
	number: number;
}

export interface ScenarioCatalogRestoration {
	/** Where the rejected catalogue was kept, relative to the project. */
	archive: string;
	losses: ScenarioLoss[];
}

async function readOptional(path: string): Promise<null | string> {
	try {
		return await readFile(path, 'utf8');
	} catch {
		return null;
	}
}

export async function captureScenarioCatalog(projectDir: string): Promise<ScenarioCatalogSnapshot> {
	return {
		catalog: await readOptional(metadataPath(projectDir, CATALOG)),
		changelog: await readOptional(metadataPath(projectDir, CHANGELOG)),
	};
}

/** Numbered scenarios by number, each as its whitespace-collapsed text without the number. */
export function parseScenarios(text: string): Map<number, string> {
	const scenarios = new Map<number, string>();
	let current: { number: number; parts: string[] } | undefined;
	const close = (): void => {
		if (current !== undefined && !scenarios.has(current.number)) {
			scenarios.set(current.number, current.parts.join(' ').replace(/\s+/g, ' ').trim());
		}
		current = undefined;
	};
	for (const line of text.split(/\r?\n/)) {
		const start = /^(\d+)\.\s+(.*)$/.exec(line);
		if (start !== null) {
			close();
			current = { number: Number(start[1]), parts: [start[2] ?? ''] };
		} else if (current !== undefined && /^\s+\S/.test(line)) {
			current.parts.push(line);
		} else {
			close();
		}
	}
	close();
	return scenarios;
}

function backtickedValues(text: string): string[] {
	return [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
}

/**
 * The existing scenarios a new catalogue drops or narrows. A scenario is omitted when its number
 * is gone, and narrowed when a backticked value it named appears nowhere in the new catalogue or
 * its text under the same number got shorter. Scenarios the new catalogue adds are not losses.
 */
export function findScenarioLosses(before: string, after: null | string): ScenarioLoss[] {
	const oldScenarios = parseScenarios(before);
	const newScenarios = after === null ? new Map<number, string>() : parseScenarios(after);
	const losses: ScenarioLoss[] = [];
	for (const [number, oldText] of oldScenarios) {
		const newText = newScenarios.get(number);
		const lostValues = backtickedValues(oldText).filter(
			(value) => after === null || !after.includes(`\`${value}\``),
		);
		if (newText === undefined) {
			losses.push({ kind: 'omitted', lostValues, number });
		} else if (lostValues.length > 0 || newText.length < oldText.length) {
			losses.push({ kind: 'narrowed', lostValues, number });
		}
	}
	return losses;
}

/**
 * Old scenario numbers the run documented: items under a "Corrected or retired" line in the text
 * it added to `.aidd/CHANGELOG.md`, each naming the number and giving a source reason ("because").
 */
export function documentedScenarioChanges(
	before: null | string,
	after: null | string,
): Set<number> {
	const documented = new Set<number>();
	if (after === null) return documented;
	const existing = new Set((before ?? '').split(/\r?\n/));
	let inList = false;
	for (const line of after.split(/\r?\n/)) {
		// Blank lines are everywhere in the old changelog too, so they neither start nor end a list.
		if (line.trim() === '') continue;
		if (existing.has(line)) {
			inList = false;
			continue;
		}
		if (/corrected or retired/i.test(line)) {
			inList = true;
			continue;
		}
		if (!inList) continue;
		const item = /^\s*-\s*(?:scenario\s+)?(\d+)\b(.*)$/i.exec(line);
		if (item === null) inList = false;
		else if (/\bbecause\b/i.test(item[2] ?? '')) documented.add(Number(item[1]));
	}
	return documented;
}

async function keepRejectedCatalog(
	projectDir: string,
	runId: string,
	text: string,
): Promise<string> {
	const dir = metadataPath(projectDir, 'reports', 'artifact-refresh');
	await mkdir(dir, { recursive: true });
	for (let attempt = 1; ; attempt += 1) {
		const name = `testing-scenarios-rejected-${runId}${attempt === 1 ? '' : `-${attempt}`}.md`;
		try {
			await writeFile(join(dir, name), text, { flag: 'wx' });
			return `.aidd/reports/artifact-refresh/${name}`;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
		}
	}
}

/**
 * Put the catalogue back when an iteration dropped or narrowed a scenario without documenting it,
 * keeping the rejected version under `.aidd/reports/artifact-refresh/` so its additions can be
 * reconciled. Returns undefined when there was nothing to restore.
 */
export async function restoreScenarioCatalog(
	projectDir: string,
	runId: string,
	before: ScenarioCatalogSnapshot,
): Promise<ScenarioCatalogRestoration | undefined> {
	if (before.catalog === null) return undefined;
	const now = await captureScenarioCatalog(projectDir);
	if (now.catalog === before.catalog) return undefined;
	const documented = documentedScenarioChanges(before.changelog, now.changelog);
	const losses = findScenarioLosses(before.catalog, now.catalog).filter(
		(loss) => !documented.has(loss.number),
	);
	if (losses.length === 0) return undefined;
	const archive =
		now.catalog === null
			? '(deleted)'
			: await keepRejectedCatalog(projectDir, runId, now.catalog);
	await writeFile(metadataPath(projectDir, CATALOG), before.catalog);
	return { archive, losses };
}

function describeLoss(loss: ScenarioLoss): string {
	const values = loss.lostValues.length > 0 ? ` (lost ${loss.lostValues.join(', ')})` : '';
	return `${loss.number} ${loss.kind}${values}`;
}

export function scenarioCatalogSummaryPart(acc: RunAccumulator): string | undefined {
	const restorations = acc.scenarioCatalogRestorations ?? [];
	if (restorations.length === 0) return undefined;
	const losses = restorations.flatMap((item) => item.losses.map(describeLoss));
	const archives = restorations.map((item) => item.archive).join(', ');
	return (
		`${scenarioCatalogRestoredMarker} restored .aidd/testing-scenarios.md after undocumented ` +
		`scenario losses: ${losses.join('; ')}; rejected catalogue kept at ${archives}`
	);
}

function restoredNote(restoration: ScenarioCatalogRestoration): string {
	const losses = restoration.losses.map(describeLoss).join('; ');
	return (
		'**aidd restored `.aidd/testing-scenarios.md` after the last iteration** because existing ' +
		`scenarios were dropped or narrowed without a documented reason: ${losses}. Your version ` +
		`is kept at \`${restoration.archive}\`.\n\n` +
		'- Keep every existing scenario word for word, and append new ones after the last number.\n' +
		"- To correct or retire one, list it in this run's `.aidd/CHANGELOG.md` entry under a " +
		'"Corrected or retired scenarios:" line, as ' +
		'`- {old number}: {what changed}, because {source evidence}`.'
	);
}

/**
 * Run the guard after an iteration. A catalogue that cannot be read or written here does not end
 * an otherwise good iteration, but the failure is never silent.
 */
export async function pushScenarioCatalogRestorations(
	acc: RunAccumulator,
	deps: OrchestratorDeps,
	before: ScenarioCatalogSnapshot | undefined,
): Promise<void> {
	if (before === undefined) return;
	let restoration: ScenarioCatalogRestoration | undefined;
	try {
		restoration = await restoreScenarioCatalog(deps.store.projectDir, acc.runId, before);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		console.error(
			`[scenarios] could not check or restore .aidd/testing-scenarios.md: ${reason}`,
		);
		return;
	}
	if (restoration === undefined) return;
	console.error(
		`[scenarios] restored .aidd/testing-scenarios.md: ${restoration.losses.map(describeLoss).join('; ')}; rejected version at ${restoration.archive}`,
	);
	acc.scenarioCatalogRestorations = [...(acc.scenarioCatalogRestorations ?? []), restoration];
	acc.pendingCarryoverNotes.push(restoredNote(restoration));
}
