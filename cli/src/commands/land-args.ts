export const LAND_USAGE = `Usage: aidd land --project-dir <dir> --run <id>
       [--apply --head <sha> --expect-ref <ref>=<sha>] [--already-in <ref>]
       [--settle --head <sha> [--keep <path>=<sha256|absent>]...]
       [--close-session <id> --reason <text>]
       [--complete --head <sha>] [--json]

Land a run held for review (aidd --worktree --hold) on the project checkout's branch, as a
fast-forward to exactly the reviewed head. Without --apply it checks and writes nothing: the held
branch must still be at its reviewed head, the checked-out branch must be an ancestor of it, and
no commit it brings may touch a staged-reference path. It prints those commits and the flags to
apply with.

--apply takes the checkout lease and refuses while an aidd run is active, while the checkout is
dirty, or unless the checked-out branch and its tip still equal --expect-ref and the held branch
still equals --head. It updates the index and working tree with git read-tree -m -u, then moves
the branch with a ref-checked git update-ref, records one landing in .aidd/landings.jsonl, and
last removes the run's worktree and branch only when they are clean and still at the head; it
reports anything it keeps. A landing interrupted partway is recovered by the next --apply from
its journal in the git directory, or refused with the state printed when git is in any other
state.

A hold whose head is already in the branch it was meant for has nothing left to land. The check
says so and prints the flags that close it. --apply then records it as already in that branch,
which stays where it is, and cleans up as after a landing: the run's worktree and branch go only
when they are clean and still at the head, and it reports anything it keeps. It refuses when the
target is no longer at the checked tip, when the worktree has uncommitted source, or when the run's
branch has moved. A hold made before aidd recorded the target doesn't say which branch that is:
name it with --already-in refs/heads/<branch>, at the check and with --apply.

A hold whose publication was cut short has records and a pin that may not agree yet. The check says so
and stops; --apply finishes the publication first, then lands only if the pin is still --head. When
someone else has changed one of its files since, both refuse and name it. --settle then finishes the
publication, keeping each file named by --keep exactly as it is: it needs the hash the check printed,
and refuses a file that didn't stop it or has changed again. The landing records what was kept.

A hold made by a pipeline session stays open to that session's later steps, and land refuses until
the session ends. If the session won't come back, --close-session marks the hold closed: it needs the
session's exact id and refuses while an aidd run is active. Nothing can join the hold afterwards, and
the landing records the reason.

After landing, --complete completes every record the hold parked for review, with the landed commit
in a dated note, as aidd records close does. It needs the landed head and can be run again: a record
that is completed already is left alone.

--json prints the answer as one line of JSON instead: ok, the lines, and for a refusal a panel has
its own words for, its name.

Exit codes: 0 checked, landed, completed, settled or closed, 1 refused or failed, 2 usage.`;

export type LandArgs =
	| {
			action: 'apply';
			alreadyIn?: string | undefined;
			expectHead: string;
			expectRef: { ref: string; tip: string };
			projectDir: string;
			runId: string;
	  }
	| { action: 'check'; alreadyIn?: string | undefined; projectDir: string; runId: string }
	| { action: 'close'; projectDir: string; reason: string; runId: string; sessionId: string }
	| { action: 'complete'; expectHead: string; projectDir: string; runId: string }
	| {
			action: 'settle';
			expectHead: string;
			keep: Map<string, string>;
			projectDir: string;
			runId: string;
	  };

interface Flags {
	keep: Map<string, string>;
	values: Map<string, string>;
}

interface Target {
	projectDir: string;
	runId: string;
}

const ACTIONS = new Set(['--apply', '--complete', '--settle']);
const CLOSE_FLAGS = ['--close-session', '--reason'];
const ALREADY_IN = '--already-in';
const VALUE_FLAGS = new Set([
	...CLOSE_FLAGS,
	'--expect-ref',
	'--head',
	'--project-dir',
	'--run',
	ALREADY_IN,
]);
const KEEP = /^(.+)=([0-9a-f]{64}|absent)$/u;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/u;
// A run id names the journal file, so it is held to the characters run ids use.
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function addKeep(keep: Map<string, string>, value: string | undefined): string | undefined {
	const [, path, hash] = KEEP.exec(value ?? '') ?? [];
	if (path === undefined || hash === undefined) return '--keep takes <path>=<sha256|absent>';
	if (keep.has(path)) return `--keep names ${path} twice`;
	keep.set(path, hash);
	return undefined;
}

function addValue(
	values: Map<string, string>,
	flag: string,
	value: string | undefined,
): string | undefined {
	if (!VALUE_FLAGS.has(flag)) return `unknown argument ${flag}`;
	if (value === undefined || values.has(flag)) return `${flag} takes one value, given once`;
	values.set(flag, value);
	return undefined;
}

function readFlags(argv: string[]): Flags | string {
	const flags: Flags = { keep: new Map(), values: new Map() };
	for (let index = 0; index < argv.length; index++) {
		const flag = argv[index] ?? '';
		if (ACTIONS.has(flag)) {
			flags.values.set(flag, '');
			continue;
		}
		const value = argv[++index];
		const wrong =
			flag === '--keep' ? addKeep(flags.keep, value) : addValue(flags.values, flag, value);
		if (wrong !== undefined) return wrong;
	}
	return flags;
}

function parseExpectRef(value: string): { ref: string; tip: string } | string {
	const at = value.lastIndexOf('=');
	const ref = value.slice(0, at);
	const tip = value.slice(at + 1);
	if (at <= 0 || !ref.startsWith('refs/heads/') || !SHA.test(tip)) {
		return '--expect-ref takes <refs/heads/branch>=<full sha>';
	}
	return { ref, tip };
}

function parseApply({ keep, values }: Flags, target: Target): LandArgs | string {
	const head = values.get('--head');
	const expect = values.get('--expect-ref');
	if (head === undefined || expect === undefined)
		return '--apply needs --head and --expect-ref, as the check prints them';
	if (keep.size > 0) return '--keep goes with --settle';
	if (!SHA.test(head)) return '--head takes a full commit sha';
	const expectRef = parseExpectRef(expect);
	return typeof expectRef === 'string'
		? expectRef
		: {
				...target,
				action: 'apply',
				alreadyIn: values.get(ALREADY_IN),
				expectHead: head,
				expectRef,
			};
}

function parseSettle({ keep, values }: Flags, target: Target): LandArgs | string {
	const head = values.get('--head');
	if (values.has('--expect-ref')) return '--expect-ref goes with --apply';
	if (head === undefined) return '--settle needs --head, as the check prints it';
	if (!SHA.test(head)) return '--head takes a full commit sha';
	return { ...target, action: 'settle', expectHead: head, keep };
}

function parseComplete({ keep, values }: Flags, target: Target): LandArgs | string {
	const head = values.get('--head');
	if (values.has('--expect-ref')) return '--expect-ref goes with --apply';
	if (keep.size > 0) return '--keep goes with --settle';
	if (head === undefined || !SHA.test(head)) return '--complete needs --head, the landed commit';
	return { ...target, action: 'complete', expectHead: head };
}

function parseCheck({ keep, values }: Flags, target: Target): LandArgs | string {
	if (values.has('--head') || values.has('--expect-ref'))
		return '--head and --expect-ref go with --apply';
	if (keep.size > 0) return '--keep goes with --settle';
	return { ...target, action: 'check', alreadyIn: values.get(ALREADY_IN) };
}

function closeFlagError({ keep, values }: Flags): string | undefined {
	const sessionId = values.get('--close-session');
	if (sessionId === undefined) return '--reason goes with --close-session';
	if (!RUN_ID.test(sessionId)) return `--close-session ${sessionId} is not a session id`;
	const others = [...ACTIONS, ALREADY_IN, '--expect-ref', '--head'].some((flag) =>
		values.has(flag),
	);
	return others || keep.size > 0
		? '--close-session is a separate step; give it alone'
		: undefined;
}

function parseClose(flags: Flags, target: Target): LandArgs | string {
	const wrong = closeFlagError(flags);
	if (wrong !== undefined) return wrong;
	const reason = flags.values.get('--reason')?.trim() ?? '';
	if (reason === '') return '--close-session needs a --reason';
	const sessionId = flags.values.get('--close-session') ?? '';
	return { ...target, action: 'close', reason, sessionId };
}

function alreadyInError({ values }: Flags): string | undefined {
	const ref = values.get(ALREADY_IN);
	if (ref === undefined) return undefined;
	if (!ref.startsWith('refs/heads/')) return `${ALREADY_IN} takes <refs/heads/branch>`;
	return values.has('--complete') || values.has('--settle')
		? `${ALREADY_IN} goes with the check or --apply`
		: undefined;
}

function parseAction(flags: Flags, target: Target): LandArgs | string {
	if (CLOSE_FLAGS.some((flag) => flags.values.has(flag))) return parseClose(flags, target);
	const wrong = alreadyInError(flags);
	if (wrong !== undefined) return wrong;
	const given = [...ACTIONS].filter((action) => flags.values.has(action));
	if (given.length > 1) return `${given.join(' and ')} are separate steps; give one`;
	switch (given[0]) {
		case '--apply':
			return parseApply(flags, target);
		case '--complete':
			return parseComplete(flags, target);
		case '--settle':
			return parseSettle(flags, target);
		default:
			return parseCheck(flags, target);
	}
}

/** The parsed arguments, or the usage error. */
export function parseLandArgs(argv: string[]): LandArgs | string {
	const flags = readFlags(argv);
	if (typeof flags === 'string') return flags;
	const projectDir = flags.values.get('--project-dir');
	const runId = flags.values.get('--run');
	if (projectDir === undefined || runId === undefined)
		return '--project-dir and --run are required';
	if (!RUN_ID.test(runId)) return `--run ${runId} is not a run id`;
	return parseAction(flags, { projectDir, runId });
}
