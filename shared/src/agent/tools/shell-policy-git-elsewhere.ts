/**
 * Git outside the run's own repository, for a run whose root is wider than its working directory.
 *
 * A no-project scheduled run works in aidd's `data/scheduled-no-project`, its own repository, and
 * may reach the whole applications root (scheduled-tasks, last list, clauses 27 to 31).
 * Containment alone would then let `git -C <aidd> commit` through: the path is inside the root, and
 * a commit discards nothing. #65722 was exactly that, a scheduled run committing in aidd's checkout.
 * So git that works anywhere but the run's directory may only read, and any other `.git` folder
 * may not be named at all.
 *
 * "Elsewhere" is `-C`, `--git-dir` or `--work-tree` naming another folder, a `GIT_DIR`-family
 * variable, a `-c` key that moves the work tree or pulls in other config, any `cd`/`pushd` in the
 * command that leaves the working directory, or a wrapper before `git` that may run it elsewhere
 * (`env -C`, `find -execdir`; shell-policy-git-wrappers.ts). A word the check cannot read (a
 * variable, an option whose value it can't place) counts against the command. Each bash call starts
 * afresh in the working directory, so nothing carries from one call to the next.
 *
 * This judges only the command as given. Git that a program started by the command runs is stopped
 * at the ref update instead, by the hook shell-wide-root-env.ts installs.
 */

import { isGitFolderName } from './git-folder.ts';
import { gitReadings } from './shell-policy-git-input.ts';
import { envLeaves, type Inside, prefixLeaves } from './shell-policy-git-wrappers.ts';
import { isGitBinary, QUOTES_ARE_TEXT, simpleCommands } from './shell-policy-git.ts';
import { expandsAtRuntime, isPathWithinWorkspaceRoot } from './shell-policy-paths.ts';
import { commandPositions, commandWord } from './shell-policy-shells.ts';
import { QUOTED_SPAN, tokenizeShell } from './shell-policy-tokens.ts';

/** Subcommands that only read the repository. Anything else, elsewhere, is refused. */
const READS = new Set([
	'blame',
	'cat-file',
	'describe',
	'diff',
	'for-each-ref',
	'grep',
	'log',
	'ls-files',
	'ls-tree',
	'merge-base',
	'rev-list',
	'rev-parse',
	'shortlog',
	'show',
	'show-ref',
	'status',
]);

/** Global options that take no value, and that change nothing about where git works. */
const PLAIN_GLOBAL_OPTIONS = new Set([
	'--literal-pathspecs',
	'--no-optional-locks',
	'--no-pager',
	'--no-replace-objects',
	'-P',
]);

/** Variables that point git at another repository, index or work tree, or inject config. */
const GIT_LOCATION_VARIABLE =
	/(?:^|[^A-Za-z0-9_])(GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CONFIG\w*))=("[^"]*"|'[^']*'|[^\s;|&)]*)/g;

/** A `-c` key that moves the work tree or reads config from somewhere else. */
const LOCATION_CONFIG_KEY = /^(?:core\.(?:worktree|bare)|include\.|includeif\.)/i;

export const GIT_ELSEWHERE_DENIAL =
	"ERROR: bash command runs git outside the run's own repository in a way that writes, or that the policy cannot read; there, git may only read (log, show, diff, status and the like), and no other repository's .git folder may be named";

/** @returns The denial, or null. Only called when the root is wider than the working directory. */
export function checkGitElsewhere(command: string, cwd: string): null | string {
	const inside = (target: string): boolean =>
		!expandsAtRuntime(target) && isPathWithinWorkspaceRoot(target, cwd, process.platform, cwd);
	const readings = gitReadings(command);
	if (readings === null) return GIT_ELSEWHERE_DENIAL;
	for (const reading of readings) {
		if (namesOtherGitFolder(reading, inside)) return GIT_ELSEWHERE_DENIAL;
		if (readingWritesElsewhere(reading, inside)) return GIT_ELSEWHERE_DENIAL;
	}
	return null;
}

function readingWritesElsewhere(reading: string, inside: Inside, inherited = false): boolean {
	const leaves =
		inherited || leavesWorkingDirectory(reading, inside) || pointsGitElsewhere(reading, inside);
	for (const honourQuotes of [true, false]) {
		for (const segment of simpleCommands(reading, honourQuotes)) {
			if (segmentWritesElsewhere(segment, leaves, inside)) return true;
		}
	}
	return false;
}

function segmentWritesElsewhere(segment: string, leaves: boolean, inside: Inside): boolean {
	const tokens = tokenizeShell(segment);
	const words = tokens.map((token) => token.text.split('\\').join(''));
	if (wordsWriteElsewhere(words, leaves, inside)) return true;
	// A quoted git command handed to something that runs it (`pwsh -c "git -C ..."`).
	if (QUOTES_ARE_TEXT.has(commandWord(words))) return false;
	// `env -C .. sh -c "git commit"`: the quoted command runs where env moved to.
	const moved =
		leaves || words.some((word, at) => word === 'env' && envLeaves(words, at, inside));
	return tokens.some(
		(token) =>
			token.unquoted.includes(QUOTED_SPAN) &&
			/\s/.test(token.text) &&
			readingWritesElsewhere(token.text.replace(/["'()]/g, ' '), inside, moved),
	);
}

function wordsWriteElsewhere(words: string[], leaves: boolean, inside: Inside): boolean {
	const positions = new Set(commandPositions(words));
	return words.some((word, index) => {
		// A variable in command position may hold `git`.
		const mayBeGit = isGitBinary(word) || (word.startsWith('$') && positions.has(index));
		if (!mayBeGit) return false;
		const moved = leaves || prefixLeaves(words.slice(0, index), inside);
		return invocationWritesElsewhere(words.slice(index + 1), moved, inside);
	});
}

function invocationWritesElsewhere(args: string[], leaves: boolean, inside: Inside): boolean {
	const invocation = readInvocation(args, inside);
	if (invocation === 'unreadable') return true;
	return (leaves || invocation.elsewhere) && !onlyReads(invocation);
}

interface Invocation {
	/** The words after the subcommand. */
	args: string[];
	/** A `-c` was given: elsewhere, config from the command line is not judged key by key. */
	configured: boolean;
	elsewhere: boolean;
	subcommand: string | undefined;
}

/** A read with nothing that runs a program: `git grep -O` opens its matches in a pager command. */
function onlyReads({ args, configured, subcommand }: Invocation): boolean {
	if (configured || subcommand === undefined || !READS.has(subcommand)) return false;
	return !args.some((arg) => /^(?:-O|--open-files-in-pager)/.test(arg));
}

/** Reads git's global options up to the subcommand. */
function readInvocation(words: string[], inside: Inside): 'unreadable' | Invocation {
	const read: Invocation = {
		args: [],
		configured: false,
		elsewhere: false,
		subcommand: undefined,
	};
	for (let index = 0; index < words.length; index += 1) {
		const word = words[index] as string;
		if (word.includes('$')) return 'unreadable';
		if (!word.startsWith('-'))
			return { ...read, args: words.slice(index + 1), subcommand: word };
		if (PLAIN_GLOBAL_OPTIONS.has(word)) continue;
		const option = splitOption(word, words[index + 1]);
		if (option.next) index += 1;
		if (!placeOption(read, option.name, option.value, inside)) return 'unreadable';
	}
	return read;
}

/**
 * An option and its value: attached (`-C/x`, `--git-dir=/x`) or, failing that, the next word.
 * @returns The name, the value, and whether the value was the next word.
 */
function splitOption(
	word: string,
	nextWord: string | undefined,
): { name: string; next: boolean; value: string | undefined } {
	const attached = /^(-C|-c|--git-dir|--work-tree)(?:=|(?<=^-[Cc]))(.+)$/.exec(word);
	if (attached === null) return { name: word, next: true, value: nextWord };
	return { name: attached[1] as string, next: false, value: attached[2] };
}

/**
 * Records what one global option says about where git works.
 * @returns False when the option or its value cannot be placed: any option other than `-C`, `-c`,
 * `--git-dir` and `--work-tree` (`--exec-path`, `--namespace`, `--config-env`), or a variable.
 */
function placeOption(
	read: Invocation,
	name: string,
	value: string | undefined,
	inside: Inside,
): boolean {
	if (value === undefined || value.includes('$')) return false;
	if (name === '-c') {
		read.configured = true;
		read.elsewhere ||= LOCATION_CONFIG_KEY.test(value);
		return true;
	}
	if (!['--git-dir', '--work-tree', '-C'].includes(name)) return false;
	read.elsewhere ||= !inside(value);
	return true;
}

/** A `cd`, `pushd` or `popd` that can leave the working directory, for any git that follows. */
function leavesWorkingDirectory(reading: string, inside: Inside): boolean {
	for (const segment of simpleCommands(reading, false)) {
		const words = segment.trim().split(/\s+/);
		const at = words.findIndex((word) => /^(?:cd|pushd|popd)$/.test(word));
		if (at === -1) continue;
		const target = words
			.slice(at + 1)
			.find((word) => !/^-[A-Za-z@]+$/.test(word) && word !== '--');
		if (target === undefined || !inside(target.replace(/^["']|["']$/g, ''))) return true;
	}
	return false;
}

function pointsGitElsewhere(reading: string, inside: Inside): boolean {
	for (const match of reading.matchAll(GIT_LOCATION_VARIABLE)) {
		const name = match[1] as string;
		const value = (match[2] as string).replace(/^["']|["']$/g, '');
		if (name.startsWith('GIT_CONFIG') || name === 'GIT_NAMESPACE' || !inside(value))
			return true;
	}
	return false;
}

/** Any path in the command with a `.git` folder that is not under the working directory. */
function namesOtherGitFolder(reading: string, inside: Inside): boolean {
	for (const token of tokenizeShell(reading)) {
		for (const part of token.text.split('=')) {
			const segments = part.split(/[\\/]/);
			const at = segments.findIndex(isGitFolderName);
			if (at === -1) continue;
			if (!inside(segments.slice(0, at + 1).join('/'))) return true;
		}
	}
	return false;
}
