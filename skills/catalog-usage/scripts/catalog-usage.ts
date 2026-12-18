#!/usr/bin/env bun
// catalog-usage: inventory aidd's bundled recipes and skills against panel telemetry and their
// references, and write .aidd/reports/catalog-usage-YYYY-MM-DD.md. It reports; it never deletes,
// renames or disables a catalog entry.
//
//   bun <aidd-root>/skills/catalog-usage/scripts/catalog-usage.ts [--days <n>]

import { isWildcardHostname } from 'aidd-shared';
import { parseArgs as parseAiddArgs } from 'aidd-shared/args/index';
import { resolveConfig } from 'aidd-shared/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
	classifyItem,
	isInstant,
	type ResourceRow,
	serverWindow,
	type ServerWindow,
	usageByItem,
	type UsageFact,
	windowCoverage,
} from './classify.ts';
import { renderReport } from './render.ts';
import { collectReferences, itemKey } from './sources.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const RESOURCES = '/api/v1/telemetry/resources';
const DEFAULT_DAYS = 90;
/** How long one telemetry read may take before the panel counts as unreachable. */
export const PANEL_TIMEOUT_MS = 10_000;

interface ResourcesResponse extends Partial<Record<keyof ServerWindow, unknown>> {
	resources: ResourceRow[];
}

interface Telemetry {
	all: ResourceRow[];
	server: ServerWindow;
	window: ResourceRow[];
}

function localDate(now: Date): string {
	const pad = (value: number): string => String(value).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Read one `/api/v1/telemetry/resources` answer. A panel that doesn't answer in time, answers
 * with an error, or answers without a resources list throws, so the report reads it as unreachable.
 * @param baseUrl The panel's address.
 * @param token Its bearer token, or empty.
 * @param query The query string, with its leading `?`, or empty.
 * @param timeoutMs How long to wait for the answer.
 * @returns The answer.
 */
export async function fetchResources(
	baseUrl: string,
	token: string,
	query: string,
	timeoutMs: number = PANEL_TIMEOUT_MS,
): Promise<ResourcesResponse> {
	const response = await fetch(`${baseUrl}${RESOURCES}${query}`, {
		headers: token ? { authorization: `Bearer ${token}` } : {},
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) throw new Error(`HTTP ${response.status} from ${RESOURCES}`);
	const body = (await response.json()) as null | Partial<ResourcesResponse>;
	if (!Array.isArray(body?.resources))
		throw new Error(`${RESOURCES} answered without a resources list`);
	const bad = (body.resources as unknown[]).findIndex((row) => !isResourceRow(row));
	if (bad >= 0) throw new Error(`${RESOURCES} answered with an unreadable row (${bad})`);
	return body as ResourcesResponse;
}

/**
 * Whether one row has every field the report reads, so a bad row is refused here, inside the
 * telemetry read, and never reaches the classifier or a date format.
 * @param row One entry of the answer's resources list.
 * @returns True when the row is readable.
 */
function isResourceRow(row: unknown): row is ResourceRow {
	if (typeof row !== 'object' || row === null) return false;
	const { lastUsedAt, resourceId, resourceType, total } = row as Record<string, unknown>;
	return (
		typeof resourceId === 'string' &&
		typeof resourceType === 'string' &&
		typeof total === 'number' &&
		Number.isInteger(total) &&
		total >= 0 &&
		(lastUsedAt === null || isInstant(lastUsedAt))
	);
}

/**
 * Read the window and all-time usage from the running panel, or say why it could not.
 * @param root The aidd checkout, whose config names the panel.
 * @param days The window length.
 * @returns The telemetry, or the reason it was unreachable.
 */
async function readTelemetry(root: string, days: number): Promise<string | Telemetry> {
	try {
		const { web } = await resolveConfig(parseAiddArgs([]), { baseDir: root });
		const host = isWildcardHostname(web.hostname) ? '127.0.0.1' : web.hostname;
		const baseUrl = `http://${host.includes(':') ? `[${host}]` : host}:${web.port}`;
		const token = web.authToken ?? '';
		const windowed = await fetchResources(baseUrl, token, `?windowMs=${days * DAY_MS}`);
		const all = await fetchResources(baseUrl, token, '');
		return { all: all.resources, server: serverWindow(windowed), window: windowed.resources };
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

function parseDays(argv: string[]): number {
	const { values } = parseArgs({
		args: argv,
		options: { days: { type: 'string' } },
		strict: true,
	});
	const days = values.days === undefined ? DEFAULT_DAYS : Number(values.days);
	if (!Number.isInteger(days) || days < 1)
		throw new Error('--days must be a positive whole number');
	return days;
}

/**
 * Write the report and print its path.
 * @param argv Command-line arguments after the script.
 * @returns The exit code.
 */
async function main(argv: string[]): Promise<number> {
	const days = parseDays(argv);
	const root = resolve(import.meta.dirname, '../../..');
	const references = await collectReferences(root);
	const telemetry = await readTelemetry(root, days);
	const window = windowCoverage(
		days,
		typeof telemetry === 'string' ? telemetry : telemetry.server,
	);
	const usage =
		typeof telemetry === 'string'
			? new Map<string, UsageFact>()
			: usageByItem(telemetry.window, telemetry.all, itemKey);
	const rows = references.items.map((item) =>
		classifyItem(
			item,
			references.sources.get(itemKey(item.kind, item.id)) ?? [],
			usage.get(itemKey(item.kind, item.id)),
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
