#!/usr/bin/env bun
// catalog-usage: inventory aidd's bundled recipes and skills against their references, and write
// .aidd/reports/catalog-usage-YYYY-MM-DD.md. It reports; it never deletes, renames or disables a
// catalog entry. Launch coverage isn't proven yet, so it reads no panel telemetry: launch counts
// and last invoked read unknown, and no item is a candidate for retirement.
//
//   bun <aidd-root>/skills/catalog-usage/scripts/catalog-usage.ts

import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { classifyItem, UNPROVEN_WINDOW } from './classify.ts';
import { renderReport } from './render.ts';
import { collectReferences, itemKey } from './sources.ts';

function localDate(now: Date): string {
	const pad = (value: number): string => String(value).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Write the report and print its path.
 * @param argv Command-line arguments after the script; it takes none.
 * @returns The exit code.
 */
async function main(argv: string[]): Promise<number> {
	parseArgs({ args: argv, options: {}, strict: true });
	const root = resolve(import.meta.dirname, '../../..');
	const references = await collectReferences(root);
	const window = UNPROVEN_WINDOW;
	const rows = references.items.map((item) =>
		classifyItem(
			item,
			references.sources.get(itemKey(item.kind, item.id)) ?? [],
			undefined,
			window,
		),
	);
	const date = localDate(new Date());
	const dir = join(root, '.aidd', 'reports');
	await mkdir(dir, { recursive: true });
	const path = join(dir, `catalog-usage-${date}.md`);
	await writeFile(path, renderReport(rows, { date, warnings: references.warnings, window }));
	console.log(path);
	return 0;
}

if (import.meta.main) {
	process.exit(await main(process.argv.slice(2)));
}
