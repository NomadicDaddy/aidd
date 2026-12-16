#!/usr/bin/env bun
// dependency-updates: review a project's available dependency updates, and with --apply take the
// allowed ones under its pin policy, then run its own checks and commit only when they all pass.
// Holds come from the aidd installation's config and --skip. Writes
// .aidd/reports/dependency-updates-YYYY-MM-DD.md in the project.
//
//   bun <aidd-root>/skills/dependency-updates/scripts/dependency-updates.ts \
//     [app] [--apply] [--include-major] [--skip <pkg>]...

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
	changedPaths,
	changedSince,
	heldResolutions,
	holdMismatches,
	type Resolution,
	snapshotFiles,
	stagedPaths,
	verifyResolutions,
	writeSet,
	writeSpecs,
} from './apply.ts';
import { runAudit } from './audit.ts';
import { type Candidate, classifyRow } from './classify.ts';
import {
	type Hold,
	mergeSkips,
	readInstallationConfig,
	resolveApp,
	userConfigPath,
} from './holds.ts';
import {
	declaredSpec,
	type Lockfile,
	type OutdatedRow,
	parseOutdatedTable,
	readLockfile,
	resolvedVersion,
	runCommand,
	type Runner,
} from './outdated.ts';
import { type ApplyReport, renderReport } from './render.ts';
import { commitIfAllowed, commitMessage, resolveChecks, runChecks } from './validate.ts';

const NOTHING_TO_APPLY = 'there was no update to apply';

/** How one run is set up. */
export interface RunOptions {
	app?: string;
	apply: boolean;
	configPath: string;
	cwd: string;
	includeMajor: boolean;
	now: Date;
	run: Runner;
	skips: string[];
}

function localDate(now: Date): string {
	const pad = (value: number): string => String(value).padStart(2, '0');
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function publishedVersions(run: Runner, dir: string, pkg: string): string[] | undefined {
	const result = run(['bun', 'info', pkg, 'versions', '--json'], dir);
	if (result.code !== 0) return undefined;
	try {
		const parsed: unknown = JSON.parse(result.stdout);
		return Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')
			? parsed
			: undefined;
	} catch {
		return undefined;
	}
}

interface PlanContext {
	dir: string;
	exactPins: boolean;
	holds: Map<string, Hold>;
	includeMajor: boolean;
	lock: Lockfile;
	run: Runner;
	versions: Map<string, string[] | undefined>;
}

function planRow(row: OutdatedRow, ctx: PlanContext): Candidate {
	const matches = ctx.lock.workspaces.filter((entry) => entry.name === row.workspace);
	const workspace = matches[0];
	if (workspace === undefined || matches.length > 1) {
		throw new Error(
			`bun outdated named workspace ${row.workspace}, which bun.lock lists ${matches.length} times.`,
		);
	}
	const declared = declaredSpec(workspace.manifest, row.name);
	const resolved = resolvedVersion(ctx.lock, workspace.name, row.name) ?? row.current;
	const base = {
		manifestPath: workspace.manifestPath,
		name: row.name,
		resolved,
		workspace: workspace.name,
	};
	if (declared === undefined) {
		return {
			...base,
			field: '',
			reason: 'not a direct dependency here',
			spec: '',
			status: 'not-changed',
		};
	}
	const hold = ctx.holds.get(row.name);
	if (hold === undefined && !ctx.versions.has(row.name)) {
		ctx.versions.set(row.name, publishedVersions(ctx.run, ctx.dir, row.name));
	}
	return classifyRow({
		...base,
		exactPins: ctx.exactPins,
		field: declared.field,
		...(hold === undefined ? {} : { hold }),
		includeMajor: ctx.includeMajor,
		spec: declared.spec,
		update: row.update,
		versions: ctx.versions.get(row.name),
	});
}

function applyUpdates(
	run: Runner,
	dir: string,
	candidates: Candidate[],
	held: Resolution[],
	scripts: Record<string, unknown>,
): ApplyReport {
	const updates = candidates.filter((candidate) => candidate.status === 'update');
	const message = commitMessage(updates);
	const checks = resolveChecks(scripts);
	// Drift refuses an apply before anything else, an empty plan included.
	if (holdMismatches(held).length > 0) {
		return { checks: [], heldDrift: true, message, mismatches: [], written: [] };
	}
	if (updates.length === 0) {
		return {
			checks: [],
			commit: { committed: false, reason: NOTHING_TO_APPLY },
			message,
			mismatches: [],
			written: [],
		};
	}
	const files = writeSet(updates);
	const collision = changedPaths(run, dir, files);
	if (collision.length > 0)
		return { checks: [], collision, message, mismatches: [], written: [] };
	const wasClean =
		changedPaths(run, dir).every((path) => path.startsWith('.aidd/reports/')) &&
		stagedPaths(run, dir).length === 0;
	const written = writeSpecs(dir, updates);
	// Baselines: the manifests as written, before install (its lifecycle scripts can rewrite them),
	// and every committable file once its resolutions are verified, before the checks.
	const asWritten = snapshotFiles(dir, written);
	const installCode = run(['bun', 'install'], dir).code;
	const installRewrote = changedSince(dir, asWritten);
	const mismatches = installCode === 0 ? verifyResolutions(dir, updates, held) : [];
	const committable = [...written, 'bun.lock'];
	const verified = snapshotFiles(dir, committable);
	const results = installCode === 0 ? runChecks(run, dir, checks) : [];
	// Anything the install or the checks changed outside the update blocks the commit.
	const stray = changedPaths(run, dir).filter(
		(path) => !committable.includes(path) && !path.startsWith('.aidd/reports/'),
	);
	const commit = commitIfAllowed(run, dir, {
		checks: results,
		files: committable,
		installCode,
		message,
		mismatches,
		rewritten: [...new Set([...installRewrote, ...changedSince(dir, verified)])],
		stray,
		wasClean,
	});
	return { checks: results, commit, installCode, message, mismatches, written };
}

/**
 * Run the skill: plan, audit, optionally apply, and write the report.
 * @param options The project, flags, holds source and command runner.
 * @returns The report's path and whether the run succeeded.
 */
export function runDependencyUpdates(options: RunOptions): { ok: boolean; path: string } {
	const config = readInstallationConfig(options.configPath);
	const holds = mergeSkips(config.holds, options.skips);
	const dir = resolveApp(options.app, options.cwd, config.applicationsRoot);
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<
		string,
		unknown
	>;
	const scripts = (manifest.scripts ?? {}) as Record<string, unknown>;
	const exactPins = typeof manifest.spernakit_version === 'string';
	const outdated = options.run(['bun', 'outdated', '-r'], dir);
	if (outdated.code !== 0)
		throw new Error(`bun outdated exited ${outdated.code}: ${outdated.stderr.trim()}`);
	const ctx: PlanContext = {
		dir,
		exactPins,
		holds,
		includeMajor: options.includeMajor,
		lock: readLockfile(dir),
		run: options.run,
		versions: new Map(),
	};
	const candidates = parseOutdatedTable(outdated.stdout).map((row) => planRow(row, ctx));
	const audit = runAudit(options.run, dir, scripts);
	const held = heldResolutions(dir, holds);
	const apply = options.apply
		? applyUpdates(options.run, dir, candidates, held, scripts)
		: undefined;
	const date = localDate(options.now);
	const reports = join(dir, '.aidd', 'reports');
	mkdirSync(reports, { recursive: true });
	const path = join(reports, `dependency-updates-${date}.md`);
	const project = String(manifest.name ?? dir);
	writeFileSync(
		path,
		renderReport({
			...(apply === undefined ? {} : { apply }),
			audit,
			candidates,
			configPath: options.configPath,
			date,
			exactPins,
			holdMismatches: holdMismatches(held),
			includeMajor: options.includeMajor,
			project,
		}),
	);
	const ok =
		apply === undefined ||
		(apply.commit?.committed === true && apply.commit.hookChanged === undefined) ||
		apply.commit?.reason === NOTHING_TO_APPLY;
	return { ok, path };
}

function main(argv: string[]): number {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		args: argv,
		options: {
			apply: { type: 'boolean' },
			'include-major': { type: 'boolean' },
			skip: { multiple: true, type: 'string' },
		},
		strict: true,
	});
	if (positionals.length > 1) throw new Error('Name at most one project.');
	const result = runDependencyUpdates({
		...(positionals[0] === undefined ? {} : { app: positionals[0] }),
		apply: values.apply === true,
		configPath: userConfigPath(),
		cwd: process.cwd(),
		includeMajor: values['include-major'] === true,
		now: new Date(),
		run: runCommand,
		skips: values.skip ?? [],
	});
	console.log(result.path);
	return result.ok ? 0 : 1;
}

if (import.meta.main) {
	process.exit(main(process.argv.slice(2)));
}
