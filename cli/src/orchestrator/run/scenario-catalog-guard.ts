import { metadataPath } from 'aidd-shared/metadata/paths';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';

import {
	documentedScenarioChanges,
	findScenarioLosses,
	parseScenarios,
	type ScenarioLoss,
} from './scenario-catalog-parse.ts';

// An agent edits `.aidd/testing-scenarios.md` directly, so the rule that a refresh keeps every
// existing scenario (refresh-project-artifacts step 5, testing-scenarios' augment mode) is enforced
// here rather than only requested. Artifact runs that rewrote the catalogue dropped named flags,
// values, exit codes and acceptance checks while still reporting a clean refresh (Steward #72805).
// A scenario may still be corrected or retired, but only with a "Corrected or retired" item in the
// run's `.aidd/CHANGELOG.md` entry that names it and gives the source reason.

export const scenarioCatalogRestoredMarker = 'scenario_catalog_restored:';
export const scenarioCatalogUncheckedMarker = 'scenario_catalog_unchecked:';

const CATALOG = 'testing-scenarios.md';
const CHANGELOG = 'CHANGELOG.md';

export interface ScenarioCatalogSnapshot {
	catalog: null | string;
	changelog: null | string;
	/** Set when the snapshot itself could not be read, so the iteration is reported unchecked. */
	error?: string;
}

/** What the guard did about one iteration: put the catalogue back, or could not check it. */
export type ScenarioCatalogFinding =
	| { archive: string; kind: 'restored'; losses: ScenarioLoss[] }
	| { kind: 'unchecked'; reason: string };

async function readOptional(path: string): Promise<null | string> {
	try {
		return await readFile(path, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw err;
	}
}

async function readScenarioCatalog(projectDir: string): Promise<ScenarioCatalogSnapshot> {
	return {
		catalog: await readOptional(metadataPath(projectDir, CATALOG)),
		changelog: await readOptional(metadataPath(projectDir, CHANGELOG)),
	};
}

/** The pre-iteration snapshot. A read failure is kept on it rather than ending the iteration. */
export async function captureScenarioCatalog(projectDir: string): Promise<ScenarioCatalogSnapshot> {
	try {
		return await readScenarioCatalog(projectDir);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		return { catalog: null, changelog: null, error: reason };
	}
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
 * reconciled. A catalogue whose format the parser reads no scenarios from fails closed as
 * unchecked instead of passing. Returns undefined when there was nothing to report.
 */
export async function checkScenarioCatalog(
	projectDir: string,
	runId: string,
	before: ScenarioCatalogSnapshot,
): Promise<ScenarioCatalogFinding | undefined> {
	if (before.error !== undefined) {
		return {
			kind: 'unchecked',
			reason: `its copy before the iteration could not be read (${before.error})`,
		};
	}
	if (before.catalog === null) return undefined;
	const now = await readScenarioCatalog(projectDir);
	if (now.catalog === before.catalog) return undefined;
	if (parseScenarios(before.catalog).size === 0 && before.catalog.trim() !== '') {
		return {
			kind: 'unchecked',
			reason: 'it changed, and its format has no numbered items or table rows the guard reads',
		};
	}
	return restoreUndocumentedLosses(projectDir, runId, before.catalog, before.changelog, now);
}

async function restoreUndocumentedLosses(
	projectDir: string,
	runId: string,
	catalog: string,
	changelog: null | string,
	now: ScenarioCatalogSnapshot,
): Promise<ScenarioCatalogFinding | undefined> {
	const documented = documentedScenarioChanges(changelog, now.changelog);
	const losses = findScenarioLosses(catalog, now.catalog).filter(
		(loss) => !documented.has(loss.id),
	);
	if (losses.length === 0) return undefined;
	const archive =
		now.catalog === null
			? '(deleted)'
			: await keepRejectedCatalog(projectDir, runId, now.catalog);
	await writeFile(metadataPath(projectDir, CATALOG), catalog);
	return { archive, kind: 'restored', losses };
}

function describeLoss(loss: ScenarioLoss): string {
	const values = loss.lostValues.length > 0 ? ` (lost ${loss.lostValues.join(', ')})` : '';
	return `${loss.id} ${loss.kind}${values}`;
}

function describeFinding(finding: ScenarioCatalogFinding): string {
	if (finding.kind === 'unchecked') {
		return `${scenarioCatalogUncheckedMarker} .aidd/testing-scenarios.md was not checked: ${finding.reason}`;
	}
	return (
		`${scenarioCatalogRestoredMarker} restored .aidd/testing-scenarios.md after undocumented ` +
		`scenario losses: ${finding.losses.map(describeLoss).join('; ')}; rejected catalogue kept ` +
		`at ${finding.archive}`
	);
}

export function scenarioCatalogSummaryParts(acc: RunAccumulator): string[] {
	return (acc.scenarioCatalogFindings ?? []).map(describeFinding);
}

function findingNote(finding: ScenarioCatalogFinding): string {
	if (finding.kind === 'unchecked') {
		return (
			`**aidd could not check \`.aidd/testing-scenarios.md\` after the last iteration:** ` +
			`${finding.reason}. Keep every existing scenario as it was, and append new ones.`
		);
	}
	return (
		'**aidd restored `.aidd/testing-scenarios.md` after the last iteration** because existing ' +
		`scenarios were dropped or narrowed without a documented reason: ` +
		`${finding.losses.map(describeLoss).join('; ')}. Your version is kept at ` +
		`\`${finding.archive}\`.\n\n` +
		'- Keep every existing scenario word for word, and append new ones after the last one.\n' +
		"- To correct or retire one, list it in this run's `.aidd/CHANGELOG.md` entry under a " +
		'"Corrected or retired scenarios:" line, as ' +
		'`- {old number or id}: {what changed}, because {source evidence}`.'
	);
}

/**
 * Run the guard after an iteration. A catalogue that cannot be read or written here does not end
 * the iteration, but it is never silent: the run summary and the next prompt both say so.
 */
export async function pushScenarioCatalogRestorations(
	acc: RunAccumulator,
	deps: OrchestratorDeps,
	before: ScenarioCatalogSnapshot | undefined,
): Promise<void> {
	if (before === undefined) return;
	let finding: ScenarioCatalogFinding | undefined;
	try {
		finding = await checkScenarioCatalog(deps.store.projectDir, acc.runId, before);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		finding = { kind: 'unchecked', reason: `reading or restoring it failed (${reason})` };
	}
	if (finding === undefined) return;
	console.error(`[scenarios] ${describeFinding(finding)}`);
	acc.scenarioCatalogFindings = [...(acc.scenarioCatalogFindings ?? []), finding];
	acc.pendingCarryoverNotes.push(findingNote(finding));
}
