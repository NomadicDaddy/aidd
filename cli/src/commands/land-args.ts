export const LAND_USAGE = `Usage: aidd land --project-dir <dir> --run <id>
       [--apply --head <sha> --expect-ref <ref>=<sha>]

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

After landing, complete the feature record with a pinned aidd records change.

Exit codes: 0 checked or landed, 1 refused or failed, 2 usage.`;

export type LandArgs =
	| { apply: false; projectDir: string; runId: string }
	| {
			apply: true;
			expectHead: string;
			expectRef: { ref: string; tip: string };
			projectDir: string;
			runId: string;
	  };

const VALUE_FLAGS = new Set(['--expect-ref', '--head', '--project-dir', '--run']);
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/u;
// A run id names the journal file, so it is held to the characters run ids use.
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function readFlags(argv: string[]): Map<string, string> | string {
	const flags = new Map<string, string>();
	for (let index = 0; index < argv.length; index++) {
		const flag = argv[index] ?? '';
		if (flag === '--apply') {
			flags.set(flag, '');
			continue;
		}
		const value = argv[index + 1];
		if (!VALUE_FLAGS.has(flag)) return `unknown argument ${flag}`;
		if (value === undefined || flags.has(flag)) return `${flag} takes one value, given once`;
		flags.set(flag, value);
		index++;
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

function parseApply(
	flags: Map<string, string>,
	base: { projectDir: string; runId: string },
): LandArgs | string {
	const head = flags.get('--head');
	const expect = flags.get('--expect-ref');
	if (head === undefined || expect === undefined)
		return '--apply needs --head and --expect-ref, as the check prints them';
	if (!SHA.test(head)) return '--head takes a full commit sha';
	const expectRef = parseExpectRef(expect);
	return typeof expectRef === 'string'
		? expectRef
		: { ...base, apply: true, expectHead: head, expectRef };
}

function parseCheck(
	flags: Map<string, string>,
	base: { projectDir: string; runId: string },
): LandArgs | string {
	if (flags.has('--head') || flags.has('--expect-ref'))
		return '--head and --expect-ref go with --apply';
	return { ...base, apply: false };
}

/** The parsed arguments, or the usage error. */
export function parseLandArgs(argv: string[]): LandArgs | string {
	const flags = readFlags(argv);
	if (typeof flags === 'string') return flags;
	const projectDir = flags.get('--project-dir');
	const runId = flags.get('--run');
	if (projectDir === undefined || runId === undefined)
		return '--project-dir and --run are required';
	if (!RUN_ID.test(runId)) return `--run ${runId} is not a run id`;
	return flags.has('--apply')
		? parseApply(flags, { projectDir, runId })
		: parseCheck(flags, { projectDir, runId });
}
