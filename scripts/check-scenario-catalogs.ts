#!/usr/bin/env bun
/**
 * check-scenario-catalogs.ts
 *
 * Enforces: the scenario guard keys every catalogue by its scenarios. No assertion ID: this is the
 * fleet parse check a change to scenario-catalog-parse.ts runs, not an invariant of this repository.
 *
 * Reads every `<root>/<app>/.aidd/testing-scenarios.md` and compares the ids the guard keys each
 * catalogue by with the ids its scenario headings carry, naming each catalogue where they disagree.
 * A count of parsed items is not enough. Before the 3.9.42 merge, wopr-decryptor's 58
 * `#### Scenario 1.2:` headings parsed to 25 step ids, the count looked plausible, and deleting a
 * whole scenario went unseen (Roger #73376, Morticia #73398). The headings here are found with a
 * looser pattern than the parser's, so a heading shape the parser misses shows as a disagreement.
 *
 * Usage: bun run check:scenario-catalogs [--root <dir>]  (default: the folder holding this repo)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exit } from 'node:process';
import { parseArgs } from 'node:util';

import { markFences, parseScenarios } from '../cli/src/orchestrator/run/scenario-catalog-parse.ts';

// `## 3. Title`, `#### Scenario 1.2: Title`, `### Test 4 - Title`, `## J21 — Title`.
const SCENARIO_HEADING =
	/^#{1,6}[ \t]+(?:(?:scenario|test|case)[ \t]+)?([a-z]?\d+(?:\.\d+)*)[ \t]*[.:)\-–—]/i;

/**
 * A catalogue's scenario heading ids, lowercased as the guard keys them. Fenced lines are skipped
 * with the parser's own fence tracking, so a ```sh example inside a ````md block stays fenced.
 */
export function headingIds(text: string): string[] {
	const ids: string[] = [];
	for (const [line, fenced] of markFences(text.split(/\r?\n/))) {
		const id = fenced ? undefined : SCENARIO_HEADING.exec(line)?.[1];
		if (id !== undefined) ids.push(id.toLowerCase());
	}
	return ids;
}

export interface CatalogueReport {
	/** Heading ids the guard does not key the catalogue by. */
	missed: string[];
	parsed: number;
	path: string;
	/** Parsed ids no scenario heading carries; only reported when the catalogue has headings. */
	unexpected: string[];
}

export function checkCatalogue(path: string, text: string): CatalogueReport {
	const parsed = [...parseScenarios(text).keys()];
	const headings = headingIds(text);
	const parsedSet = new Set(parsed);
	const headingSet = new Set(headings);
	return {
		missed: headings.filter((id) => !parsedSet.has(id)),
		parsed: parsed.length,
		path,
		unexpected: headings.length === 0 ? [] : parsed.filter((id) => !headingSet.has(id)),
	};
}

function catalogues(root: string): string[] {
	return readdirSync(root)
		.map((name) => join(root, name, '.aidd', 'testing-scenarios.md'))
		.filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true)
		.sort();
}

/** 0 when every catalogue under root agrees with its headings, 1 naming those that don't. */
export function runCheckScenarioCatalogs(root = resolve(import.meta.dir, '..', '..')): number {
	const reports = catalogues(root).map((path) =>
		checkCatalogue(path, readFileSync(path, 'utf8')),
	);
	if (reports.length === 0) {
		console.log(
			`[FAIL] no .aidd/testing-scenarios.md found under ${root}: nothing was checked.`,
		);
		return 1;
	}
	const disagreeing = reports.filter((r) => r.missed.length > 0 || r.unexpected.length > 0);
	for (const report of disagreeing) {
		if (report.missed.length > 0) {
			console.error(`- ${report.path}: headings not keyed: ${report.missed.join(', ')}`);
		}
		if (report.unexpected.length > 0) {
			console.error(
				`- ${report.path}: keyed ids with no heading: ${report.unexpected.join(', ')}`,
			);
		}
	}
	if (disagreeing.length === 0) {
		console.log(
			`[OK] ${reports.length} scenario catalogue(s) examined under ${root}, all keyed by their headings.`,
		);
		return 0;
	}
	console.log(
		`[FAIL] ${disagreeing.length} of ${reports.length} scenario catalogue(s) examined under ${root} disagree with their headings.`,
	);
	return 1;
}

if (import.meta.main) {
	// A bad flag or an unreadable root is not a finding about the catalogues: exit 2, not 1.
	try {
		const { root } = parseArgs({ options: { root: { type: 'string' } }, strict: true }).values;
		exit(runCheckScenarioCatalogs(root === undefined ? undefined : resolve(root)));
	} catch (err) {
		console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
		console.error('Usage: bun run check:scenario-catalogs [--root <dir>]');
		exit(2);
	}
}
