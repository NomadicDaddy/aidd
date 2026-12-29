import type { FoldReplacement } from 'aidd-shared/metadata/records/fold-spec';
import type { RecordOperation } from 'aidd-shared/metadata/records/types';

export const RECORDS_USAGE = `Usage: aidd records <operation> --project-dir <dir> [--apply] [--at <time>]
       [--expect <path>=<sha256|absent>]...

Change a project's .aidd records through one audited command. Without --apply it checks the
change and prints it, and writes nothing. With --apply it refuses while an aidd run is active
in the project, and unless every file it writes is named with --expect and still has that hash.
The one exception is a consolidate-features run's own fold or notes trim, made through the
bundle that run staged at .aidd/bin/aidd-records.js and proven to come from that run.
Every touched file is copied under .aidd/reports/records/<date>-<operation>-<id>/ first, so a
failed apply can be undone; the files publish all or none. The copy is temporary: a cleanup of
.aidd/reports may remove it, so no note should promise it.

The check prints every changed field with its whole new value, and the lines a ledger change
appends, so a reviewer reads exactly what --apply will write.

--at <YYYY-MM-DDTHH:MM:SS[.sss]Z> stamps every time the operation writes (updatedAt, completedAt,
a note's date, a ledger event) with that UTC time instead of the clock, so the check and the
--apply given the same inputs and --at print the same after hashes. A malformed, rolled-over or
future time is refused. A pinned fold copies to .aidd/reports/records/<time>-fold-<id>/, and a
pinned notes trim (a change to one record's notes alone) to <time>-change-<id>/, where the trim
is verified against the original. Both refuse a folder of that name that already exists, and the
check prints it.

Operations:
  app --from <declaration.json>
      declare in .aidd/app.json how the project's app is started for live checks: its command,
      port, data-folder arguments and committed fixture folder
  intake --from <record.json> --milestone <name>
      file a new record and its roadmap mapping together
  change --feature <id> [--set <field>=<json>]... [--unset <field>]... [--note <text>]...
         [--patch <merge-patch.json>] [--milestone <name>]
      edit fields, append notes or move the record's milestone; nothing else changes
  close --feature <id> --commit <sha> [--shipped-version <version> | --ships-nothing <why>]
        [--note <text>] [--accepted-by <who> --evidence <text>]
      completed, passing and a dated note naming the merge commit, with the version it shipped
      in or the reason nothing shipped when one is given; a record that waits for acceptance
      needs who accepted it and the evidence, and keeps both
  fold --finding <id> --into <id> --spec-file <file>
       [--replaces <number>|text|all]...
      give the target the merged spec, then remove the completed finding and its mapping. The file
      holds the target's whole new spec: a criterion or paragraph of the old one that is not in it
      is refused, unless --replaces names it as changed or dropped on purpose, by its old number,
      text (the text around the criteria) or all
  remove --feature <id>
      remove a record's folder and its roadmap mapping

Paths in --expect run from .aidd, for example features/<id>/feature.json or roadmap.json.
Exit codes: 0 checked or applied, 1 refused or failed (the project is as it was), 2 usage.`;

/** The value-taking flags each operation accepts; `*` marks a flag that may repeat. */
const OPERATION_FLAGS: Record<RecordOperation, string[]> = {
	app: ['from'],
	change: ['feature', 'milestone', 'note*', 'patch', 'set*', 'unset*'],
	close: [
		'accepted-by',
		'commit',
		'evidence',
		'feature',
		'note',
		'shipped-version',
		'ships-nothing',
	],
	fold: ['finding', 'into', 'replaces*', 'spec-file'],
	intake: ['from', 'milestone'],
	remove: ['feature'],
};

const REQUIRED: Record<RecordOperation, string[]> = {
	app: ['from'],
	change: ['feature'],
	close: ['commit', 'feature'],
	fold: ['finding', 'into', 'spec-file'],
	intake: ['from', 'milestone'],
	remove: ['feature'],
};

export interface RecordsArgs {
	apply: boolean;
	/** The time to stamp instead of the clock, from --at. */
	at?: Date;
	expect: Map<string, string>;
	flags: Map<string, string[]>;
	operation: RecordOperation;
	projectDir: string;
}

export class RecordsUsageError extends Error {}

function isOperation(value: string | undefined): value is RecordOperation {
	return value !== undefined && value in OPERATION_FLAGS;
}

function addExpect(expect: Map<string, string>, value: string): void {
	const match = /^(.+)=([a-f\d]{64}|absent)$/iu.exec(value);
	if (match?.[1] === undefined || match[2] === undefined) {
		throw new RecordsUsageError(`--expect takes <path>=<sha256|absent>, not ${value}`);
	}
	expect.set(match[1].replaceAll('\\', '/'), match[2].toLowerCase());
}

const AT_FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

/** An --at time: the toISOString form only, so a rolled-over date such as 02-30 is refused. */
function parseAt(args: RecordsArgs, value: string): void {
	if (args.at !== undefined) throw new RecordsUsageError('--at is given twice');
	const at = new Date(value);
	const normalized = value.length === 20 ? `${value.slice(0, 19)}.000Z` : value;
	if (!AT_FORM.test(value) || Number.isNaN(at.getTime()) || at.toISOString() !== normalized) {
		throw new RecordsUsageError(
			`--at takes a UTC time as YYYY-MM-DDTHH:MM:SS[.sss]Z, not ${value}`,
		);
	}
	args.at = at;
}

function addFlag(args: RecordsArgs, name: string, value: string): void {
	const allowed = OPERATION_FLAGS[args.operation];
	const repeatable = allowed.includes(`${name}*`);
	if (!repeatable && !allowed.includes(name)) {
		throw new RecordsUsageError(`records ${args.operation} does not take --${name}`);
	}
	const values = args.flags.get(name) ?? [];
	if (!repeatable && values.length > 0) throw new RecordsUsageError(`--${name} is given twice`);
	args.flags.set(name, [...values, value]);
}

function takeValue(argv: string[], index: number): string {
	const value = argv[index + 1];
	if (value === undefined || value.startsWith('--')) {
		throw new RecordsUsageError(`missing value for ${argv[index] ?? ''}`);
	}
	return value;
}

/** A value flag every operation takes, or one of the operation's own. */
function readValueFlag(args: RecordsArgs, arg: string, value: string): void {
	if (arg === '--project-dir') args.projectDir = value;
	else if (arg === '--expect') addExpect(args.expect, value);
	else if (arg === '--at') parseAt(args, value);
	else addFlag(args, arg.slice(2), value);
}

function readFlags(args: RecordsArgs, argv: string[]): RecordsArgs {
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index] ?? '';
		if (arg === '--apply') {
			args.apply = true;
			continue;
		}
		if (!arg.startsWith('--')) throw new RecordsUsageError(`unexpected argument ${arg}`);
		readValueFlag(args, arg, takeValue(argv, index++));
	}
	return args;
}

/** Parse `aidd records` arguments; throws RecordsUsageError for anything malformed. */
export function parseRecordsArgs(argv: string[]): RecordsArgs {
	const operation = argv[0];
	if (!isOperation(operation)) {
		throw new RecordsUsageError(`unknown or missing operation: ${operation ?? '(none)'}`);
	}
	const base: RecordsArgs = {
		apply: false,
		expect: new Map(),
		flags: new Map(),
		operation,
		projectDir: '',
	};
	const args = readFlags(base, argv.slice(1));
	const missing = [
		...(args.projectDir === '' ? ['project-dir'] : []),
		...REQUIRED[operation].filter((name) => !args.flags.has(name)),
	];
	if (missing.length > 0) {
		throw new RecordsUsageError(`missing ${missing.map((name) => `--${name}`).join(', ')}`);
	}
	return args;
}

/** What each --replaces of a fold names. */
export function foldReplacements(args: RecordsArgs): FoldReplacement[] {
	return (args.flags.get('replaces') ?? []).map((value) => {
		if (value === 'all' || value === 'text') return value;
		if (/^\d+$/u.test(value)) return Number(value);
		throw new RecordsUsageError(
			`--replaces takes one criterion number, text or all, not ${value}`,
		);
	});
}

/** The single value of a flag, or undefined. */
export function flag(args: RecordsArgs, name: string): string | undefined {
	return args.flags.get(name)?.[0];
}
