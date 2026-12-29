import { executePlan, type ExecuteResult } from 'aidd-shared/metadata/records/execute';
import { expectedFlags } from 'aidd-shared/metadata/records/guards';
import { isNotesTrim } from 'aidd-shared/metadata/records/in-run';
import { planApp } from 'aidd-shared/metadata/records/plan-app';
import { planChange, planClose } from 'aidd-shared/metadata/records/plan-change';
import { planIntake } from 'aidd-shared/metadata/records/plan-intake';
import { planFold, planRemove } from 'aidd-shared/metadata/records/plan-remove';
import { liveProbe } from 'aidd-shared/metadata/records/run-identity';
import {
	type ProjectSnapshot,
	readProjectSnapshot,
	sha256OrAbsent,
} from 'aidd-shared/metadata/records/snapshot';
import { archiveFolder, pinnedArchiveFolder } from 'aidd-shared/metadata/records/staging';
import {
	type RawRecord,
	RecordCleanupIncomplete,
	type RecordPlan,
	RecordPublishFailure,
	RecordRefusal,
	RecordRestoreFailure,
} from 'aidd-shared/metadata/records/types';
import { describeChange } from 'aidd-shared/metadata/records/value-diff';
import { featureValidationSummary } from 'aidd-shared/metadata/store/validation';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
	flag,
	foldReplacements,
	parseRecordsArgs,
	RECORDS_USAGE,
	type RecordsArgs,
	RecordsUsageError,
} from './records-args.ts';

function parseJsonValue(text: string, what: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new RecordsUsageError(`${what} is not JSON; quote strings, as in status='"backlog"'`);
	}
}

/** A flag the operation requires; parseRecordsArgs has already refused a missing one. */
function required(args: RecordsArgs, name: string): string {
	return flag(args, name) ?? '';
}

function setFields(args: RecordsArgs): RawRecord | undefined {
	const pairs = args.flags.get('set');
	if (pairs === undefined) return undefined;
	const set: RawRecord = {};
	for (const pair of pairs) {
		const at = pair.indexOf('=');
		if (at < 1) throw new RecordsUsageError(`--set takes <field>=<json>, not ${pair}`);
		set[pair.slice(0, at)] = parseJsonValue(pair.slice(at + 1), `--set ${pair.slice(0, at)}`);
	}
	return set;
}

async function readPatch(path: string | undefined): Promise<RawRecord | undefined> {
	if (path === undefined) return undefined;
	const value = parseJsonValue(await readInput(path), `--patch ${path}`);
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new RecordsUsageError(`--patch ${path} must hold a JSON object`);
	}
	return value as RawRecord;
}

async function changePlan(
	snapshot: ProjectSnapshot,
	args: RecordsArgs,
	now: Date,
): Promise<RecordPlan> {
	const patch = await readPatch(flag(args, 'patch'));
	const set = setFields(args);
	const milestone = flag(args, 'milestone');
	const notes = args.flags.get('note');
	const unset = args.flags.get('unset');
	return planChange(
		snapshot,
		{
			feature: required(args, 'feature'),
			...(milestone === undefined ? {} : { milestone }),
			...(notes === undefined ? {} : { notes }),
			...(patch === undefined ? {} : { patch }),
			...(set === undefined ? {} : { set }),
			...(unset === undefined ? {} : { unset }),
		},
		now,
	);
}

function closePlan(snapshot: ProjectSnapshot, args: RecordsArgs, now: Date): RecordPlan {
	const note = flag(args, 'note');
	const shippedVersion = flag(args, 'shipped-version');
	const shipsNothing = flag(args, 'ships-nothing');
	const acceptedBy = flag(args, 'accepted-by');
	const evidence = flag(args, 'evidence');
	return planClose(
		snapshot,
		{
			...(acceptedBy === undefined ? {} : { acceptedBy }),
			commit: required(args, 'commit'),
			...(evidence === undefined ? {} : { evidence }),
			feature: required(args, 'feature'),
			...(note === undefined ? {} : { note }),
			...(shippedVersion === undefined ? {} : { shippedVersion }),
			...(shipsNothing === undefined ? {} : { shipsNothing }),
		},
		now,
	);
}

/** The text of a file the caller wrote. TextDecoder drops the byte-order mark some editors put first,
 * which would hide criterion 1 of a spec and make JSON unreadable. */
async function readInput(path: string): Promise<string> {
	return new TextDecoder().decode(await readFile(path));
}

async function foldPlan(
	snapshot: ProjectSnapshot,
	args: RecordsArgs,
	now: Date,
): Promise<RecordPlan> {
	const replaces = foldReplacements(args);
	const spec = await readInput(required(args, 'spec-file'));
	const finding = required(args, 'finding');
	const target = required(args, 'into');
	return planFold(snapshot, { finding, replaces, spec, target }, now);
}

async function intakePlan(
	snapshot: ProjectSnapshot,
	args: RecordsArgs,
	now: Date,
): Promise<RecordPlan> {
	const record = await readInput(required(args, 'from'));
	return planIntake(snapshot, { milestone: required(args, 'milestone'), record }, now);
}

/** The record an operation is about, which names its archive folder. */
function subject(args: RecordsArgs): string {
	if (args.operation === 'app') return 'app';
	return flag(args, args.operation === 'fold' ? 'finding' : 'feature') ?? 'new-record';
}

async function buildPlan(
	snapshot: ProjectSnapshot,
	args: RecordsArgs,
	now: Date,
): Promise<RecordPlan> {
	switch (args.operation) {
		case 'app':
			return planApp(snapshot, await readInput(required(args, 'from')));
		case 'change':
			return changePlan(snapshot, args, now);
		case 'close':
			return closePlan(snapshot, args, now);
		case 'fold':
			return foldPlan(snapshot, args, now);
		case 'intake':
			return intakePlan(snapshot, args, now);
		case 'remove':
			return planRemove(snapshot, required(args, 'feature'));
	}
}

function printPlan(plan: RecordPlan, result: ExecuteResult, archive: Archive, at?: Date): void {
	const state = result.applied ? 'APPLIED' : 'CHECK ONLY, nothing written';
	console.log(`records ${plan.operation} ${plan.id}: ${state}`);
	for (const line of plan.summary) console.log(`  ${line}`);
	for (const change of plan.changes) {
		console.log(`  ${change.path}`);
		console.log(`    before ${sha256OrAbsent(change.before)}`);
		console.log(`    after  ${sha256OrAbsent(change.after)}`);
		for (const line of describeChange(change)) console.log(`      ${line}`);
	}
	console.log(`  check-features: ${featureValidationSummary(result.validation.after)}`);
	if (result.applied) {
		console.log(`  archive: .aidd/${archive.folder}`);
		return;
	}
	printNextStep(plan, archive, at);
}

/** After a check: the archive a pinned operation will use, and how to apply. */
function printNextStep(plan: RecordPlan, archive: Archive, at?: Date): void {
	// A name fixed by --at is known before the apply: a notes trim is verified against that copy.
	if (archive.pinned) console.log(`  archive, named by --at: .aidd/${archive.folder}`);
	console.log(`  to apply, add: ${['--apply', ...expectedFlags(plan.changes)].join(' ')}`);
	if (at !== undefined) {
		console.log(`  and keep --at ${at.toISOString()}, the time these hashes were stamped with`);
	}
}

/** The archive folder, `.aidd`-relative, and whether --at fixed its name. */
interface Archive {
	folder: string;
	pinned: boolean;
}

/** A fold, or a change that rewrites only one record's notes: a notes trim, in a run or by hand. */
function namesItsArchive(plan: RecordPlan): boolean {
	return plan.operation === 'fold' || isNotesTrim(plan);
}

/**
 * The plan and its archive folder. A pinned fold and a pinned notes trim are named by the --at
 * time, so the caller knows where the original will be before it applies; every other archive keeps
 * the day's name.
 */
async function planWithArchive(
	snapshot: ProjectSnapshot,
	args: RecordsArgs,
	clock: Date,
): Promise<{ archive: Archive; plan: RecordPlan }> {
	const now = args.at ?? clock;
	const id = subject(args);
	const plan = await buildPlan(snapshot, args, now);
	if (args.at !== undefined && namesItsArchive(plan)) {
		const folder = await pinnedArchiveFolder(snapshot.metadataDir, args.operation, id, args.at);
		return { archive: { folder, pinned: true }, plan };
	}
	const folder = await archiveFolder(snapshot.metadataDir, args.operation, id, clock);
	return { archive: { folder, pinned: false }, plan };
}

async function runOperation(args: RecordsArgs, clock: Date): Promise<number> {
	if (args.at !== undefined && args.at > clock) {
		throw new RecordsUsageError(`--at ${args.at.toISOString()} is later than the clock`);
	}
	const snapshot = await readProjectSnapshot(resolve(args.projectDir));
	const { archive, plan } = await planWithArchive(snapshot, args, clock);
	const result = await executePlan(snapshot, plan, {
		apply: args.apply,
		archive: archive.folder,
		caller: liveProbe(),
		expect: args.expect,
		...(args.at === undefined ? {} : { at: args.at }),
	});
	printPlan(plan, result, archive, args.at);
	return 0;
}

/** Print a failure the command expects and return its exit code; rethrow anything else. */
function reportFailure(err: unknown): number {
	if (err instanceof RecordCleanupIncomplete) {
		console.error(
			`Left behind by the cleanup (nothing was published):\n  ${err.leftovers.join('\n  ')}`,
		);
		return reportFailure(err.cause);
	}
	if (err instanceof RecordsUsageError) {
		console.error(`${err.message}\n\n${RECORDS_USAGE}`);
		return 2;
	}
	if (err instanceof RecordRefusal) {
		console.error(`REFUSED: ${err.message}`);
		return 1;
	}
	if (err instanceof RecordPublishFailure) {
		console.error(`FAILED: ${err.message}; every file was restored from the archive`);
		if (err.leftovers.length > 0) {
			console.error(
				`Stage files the cleanup could not remove (remove them before the next apply):\n  ${err.leftovers.join('\n  ')}`,
			);
		}
		return 1;
	}
	if (err instanceof RecordRestoreFailure) {
		console.error(`FAILED: ${err.message}. The archive and staged files were kept.`);
		console.error(`Restore by hand:\n  ${err.steps.join('\n  ')}`);
		return 1;
	}
	throw err;
}

/** `aidd records <operation>`. Returns the process exit code. `clock` is the time it runs at. */
export async function runRecordsCommand(
	argv: string[],
	clock: () => Date = () => new Date(),
): Promise<number> {
	if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
		console.log(RECORDS_USAGE);
		return argv.length === 0 ? 2 : 0;
	}
	try {
		return await runOperation(parseRecordsArgs(argv), clock());
	} catch (err) {
		return reportFailure(err);
	}
}
