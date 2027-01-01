import { metadataPath } from 'aidd-shared/metadata/paths';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { OrchestratorDeps, RunAccumulator } from './types.ts';

import { documentedScenarioChanges, withScenarioNote } from './scenario-catalog-changelog.ts';
import { putScenariosBack } from './scenario-catalog-merge.ts';
import { findScenarioLosses, parseScenarios, type ScenarioLoss } from './scenario-catalog-parse.ts';

// An agent edits `.aidd/testing-scenarios.md` directly, so the rule that a refresh keeps every
// existing scenario (refresh-project-artifacts step 5, testing-scenarios' augment mode) is enforced
// here rather than only requested. Artifact runs that rewrote the catalogue dropped named flags,
// values, exit codes and acceptance checks while still reporting a clean refresh (Steward #72805).
// A scenario may still be corrected or retired, but only with a "Corrected or retired" item in the
// run's `.aidd/CHANGELOG.md` entry that names it and gives the source reason. Without one, only that
// scenario is put back; the whole catalogue is, when the two versions can't be told apart safely.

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

/** What the guard did about one iteration: put scenarios back, or could not check the catalogue. */
export type ScenarioCatalogFinding =
	| {
			/** Where the run's version is kept, or null when the run deleted the catalogue. */
			archive: null | string;
			kind: 'restored';
			losses: ScenarioLoss[];
			/** Set when the changelog entry could not be told what was put back. */
			noteError?: string;
			/** True when the whole catalogue was put back, not only the lost scenarios. */
			whole: boolean;
	  }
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
 * Put a scenario back when an iteration dropped or changed it without documenting it, keeping the
 * run's version of the catalogue under `.aidd/reports/artifact-refresh/` so nothing is lost. A
 * catalogue whose format the parser reads no scenarios from fails closed as unchecked instead of
 * passing. Returns undefined when there was nothing to report.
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
	const { catalog: rejected } = now;
	const archive =
		rejected === null ? null : await keepRejectedCatalog(projectDir, runId, rejected);
	const lost = new Set(losses.map((loss) => loss.id));
	const merged = rejected === null ? undefined : putScenariosBack(catalog, rejected, lost);
	await writeFile(metadataPath(projectDir, CATALOG), merged ?? catalog);
	const finding = { archive, kind: 'restored', losses, whole: merged === undefined } as const;
	const noteError = await noteInChangelog(projectDir, changelog, now.changelog, finding);
	return noteError === undefined ? finding : { ...finding, noteError };
}

type Restored = Extract<ScenarioCatalogFinding, { kind: 'restored' }>;

/** Say in the run's own changelog entry what was put back. Returns why that failed, if it did. */
async function noteInChangelog(
	projectDir: string,
	before: null | string,
	after: null | string,
	finding: Restored,
): Promise<string | undefined> {
	if (after === null) return undefined;
	const note = `**Taken back by aidd:** ${changelogText(finding)}`;
	const text = withScenarioNote(before, after, note);
	if (text === undefined) return undefined;
	try {
		await writeFile(metadataPath(projectDir, CHANGELOG), text);
		return undefined;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

function describeLosses({ losses }: Restored): string {
	return losses
		.map(({ id, kind, lostValues }) => {
			const values = lostValues.length > 0 ? ` (lost ${lostValues.join(', ')})` : '';
			return `${id} ${kind}${values}`;
		})
		.join('; ');
}

function changelogText(finding: Restored): string {
	const ids = finding.losses.map((loss) => loss.id).join(', ');
	const file = '`.aidd/testing-scenarios.md`';
	if (finding.archive === null) return `this run deleted ${file}, and aidd restored it.`;
	const kept = `This run's version: \`${finding.archive}\`.`;
	return finding.whole
		? `it put the whole earlier ${file} back, with every change of this run to it undone, since ` +
				`scenario ${ids} changed without being listed with a reason. ${kept}`
		: `it put scenario ${ids} back in ${file}, since the change was not listed with its reason. ${kept}`;
}

function summaryText(finding: Restored): string {
	const losses = describeLosses(finding);
	if (finding.archive === null) {
		return (
			'the run deleted .aidd/testing-scenarios.md, and aidd restored it; there is no saved ' +
			`copy of a deleted file. Scenarios lost without a documented reason: ${losses}`
		);
	}
	const kept = `the run's version is kept at ${finding.archive}`;
	return finding.whole
		? 'put the whole earlier .aidd/testing-scenarios.md back, since the two versions could not be ' +
				"told apart safely; this also undid the run's other changes to it. Set off by scenarios " +
				`lost without a documented reason: ${losses}; ${kept}`
		: 'put only these scenarios back in .aidd/testing-scenarios.md, lost without a documented ' +
				`reason: ${losses}. Everything else the run wrote there stays; ${kept}`;
}

function describeFinding(finding: ScenarioCatalogFinding): string {
	if (finding.kind === 'unchecked') {
		return `${scenarioCatalogUncheckedMarker} .aidd/testing-scenarios.md was not checked: ${finding.reason}`;
	}
	const noteError =
		finding.noteError === undefined
			? ''
			: `; .aidd/CHANGELOG.md could not be told (${finding.noteError})`;
	return `${scenarioCatalogRestoredMarker} ${summaryText(finding)}${noteError}`;
}

export function scenarioCatalogSummaryParts(acc: RunAccumulator): string[] {
	return (acc.scenarioCatalogFindings ?? []).map(describeFinding);
}

function nextPromptText(finding: Restored): string {
	const losses = describeLosses(finding);
	const file = '`.aidd/testing-scenarios.md`';
	if (finding.archive === null) {
		return `**aidd restored ${file} after the last iteration deleted it.** No copy of that iteration's version exists.`;
	}
	const kept = `Your version is kept at \`${finding.archive}\`.`;
	return finding.whole
		? `**aidd put the whole earlier ${file} back after the last iteration**, because scenarios were ` +
				`dropped or changed without a documented reason (${losses}) and the two versions could not be ` +
				`told apart safely. Your other changes to it, new scenarios included, are undone too. ${kept}`
		: `**aidd put scenarios back in ${file} after the last iteration**, because they were dropped or ` +
				`changed without a documented reason: ${losses}. Everything else you wrote there stays. ${kept}`;
}

function findingNote(finding: ScenarioCatalogFinding): string {
	if (finding.kind === 'unchecked') {
		return (
			`**aidd could not check \`.aidd/testing-scenarios.md\` after the last iteration:** ` +
			`${finding.reason}. Keep every existing scenario as it was, and append new ones.`
		);
	}
	return (
		`${nextPromptText(finding)}\n\n` +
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
