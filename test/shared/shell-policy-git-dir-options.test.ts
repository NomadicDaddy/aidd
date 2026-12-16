import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// The option sweep for the .git-directory check (Steward #101522, Roger #101518, Morticia #101519).
// The option lists are GNU coreutils 9.0's `--help` for each tool. A value-taking option must take
// its value in every spelling (`--opt V`, `--opt=V`, a unique prefix, and its short form), so the
// value is never read as an operand or as option letters.
const GIT_DIRECTORY = '.git directory';
const cwd = '/workspace/project';
const hooks = '/workspace/project/.git/hooks';

function verdict(command: string, folder = cwd): string | null {
	return checkBashWorkspacePolicy(command, folder, cwd);
}

/** The value-taking options of each tool other than the target folder, with their short letter. */
const VALUE_OPTIONS: Record<string, [long: string, prefix: string, short?: string][]> = {
	cp: [
		['no-preserve', 'no-p'],
		['sparse', 'sp'],
		['suffix', 'su', 'S'],
	],
	install: [
		['group', 'g', 'g'],
		['mode', 'm', 'm'],
		['owner', 'o', 'o'],
		['strip-program', 'strip-'],
		['suffix', 'su', 'S'],
	],
	ln: [['suffix', 'su', 'S']],
	mv: [['suffix', 'su', 'S']],
};

/** Values that a misread would take for an option, a `.git` operand or a `-t` folder. */
const VALUES = ['-d', '.git', '-t.git', 'bak'];

function spellings(
	long: string,
	prefix: string,
	short: string | undefined,
	value: string,
): string[] {
	const forms = [
		`--${long} ${value}`,
		`--${long}=${value}`,
		`--${prefix} ${value}`,
		`--${prefix}=${value}`,
	];
	return short === undefined ? forms : [...forms, `-${short} ${value}`, `-${short}${value}`];
}

/** Every tool, option, value and spelling, with the command a misread would judge wrongly. */
function sweep(): { command: string; folder: string; refused: boolean }[] {
	return Object.entries(VALUE_OPTIONS).flatMap(([tool, options]) =>
		options.flatMap(([long, prefix, short]) =>
			VALUES.flatMap((value) =>
				spellings(long, prefix, short, value).flatMap((form) => cases(tool, form)),
			),
		),
	);
}

function cases(
	tool: string,
	form: string,
): { command: string; folder: string; refused: boolean }[] {
	if (tool === 'mv') return [{ command: `mv ${form} a b`, folder: cwd, refused: false }];
	if (tool !== 'ln')
		return [{ command: `${tool} ${form} .git/config backup`, folder: cwd, refused: false }];
	return [
		{ command: `ln ${form} -s ../../evil.sh`, folder: hooks, refused: true },
		{ command: `ln ${form} -s evil.sh`, folder: cwd, refused: false },
	];
}

describe('shell workspace policy - .git-directory option sweep', () => {
	test.each(sweep())('$command (in $folder)', ({ command, folder, refused }) => {
		if (refused) expect(verdict(command, folder)).toContain(GIT_DIRECTORY);
		else expect(verdict(command, folder)).toBeNull();
	});

	// The target folder in every spelling, for every tool.
	const targetForms = [
		'--target-directory X',
		'--target-directory=X',
		'--t X',
		'--t=X',
		'-t X',
		'-tX',
		'-vtX',
	];
	test.each(
		['cp', 'install', 'ln', 'mv'].flatMap((tool) => targetForms.map((form) => [tool, form])),
	)('%s %s names the target folder', (tool, form) => {
		expect(verdict(`${tool} ${form.replace('X', '.git/x')} a`)).toContain(GIT_DIRECTORY);
		const read = verdict(`${tool} ${form.replace('X', 'backup')} .git/config`);
		// mv removes what it moves; the others only read it.
		if (tool === 'mv') expect(read).toContain(GIT_DIRECTORY);
		else expect(read).toBeNull();
	});

	// Every option that takes no value, or one only after `=`, leaves the next word alone. A swallowed
	// word would hide the `.git` operand of mv, the -t folder of cp and install, and the lone
	// operand of ln.
	const NO_SEPARATE_VALUE: Record<string, string> = {
		cp:
			'archive attributes-only backup context copy-contents debug dereference force help ' +
			'interactive keep-directory-symlink link no-clobber no-dereference no-target-directory ' +
			'one-file-system parents preserve recursive reflink remove-destination ' +
			'strip-trailing-slashes symbolic-link update verbose version',
		install:
			'backup compare context debug directory help no-target-directory preserve-context ' +
			'preserve-timestamps strip verbose version',
		ln: 'backup directory force help interactive logical no-dereference no-target-directory physical relative symbolic verbose version',
		mv: 'backup context debug exchange force help interactive no-clobber no-copy no-target-directory strip-trailing-slashes update verbose version',
	};
	test.each(
		Object.entries(NO_SEPARATE_VALUE).flatMap(([tool, list]) =>
			list.split(' ').map((option) => [tool, option]),
		),
	)('%s --%s takes nothing from the next word', (tool, option) => {
		if (tool === 'mv') expect(verdict(`mv --${option} .git b`)).toContain(GIT_DIRECTORY);
		else if (tool === 'ln')
			expect(verdict(`ln --${option} ../../evil.sh`, hooks)).toContain(GIT_DIRECTORY);
		else expect(verdict(`${tool} --${option} -t.git a b`)).toContain(GIT_DIRECTORY);
	});

	// An option that takes a value only after `=` takes nothing from the next word.
	test.each([
		['mv --backup .git b', cwd],
		['mv --update .git b', cwd],
		['ln --backup ../../evil.sh', hooks],
		['ln --backup -s ../../evil.sh', hooks],
	])('%s keeps its next word as an operand (in %s)', (command, folder) => {
		expect(verdict(command, folder)).toContain(GIT_DIRECTORY);
	});
	test.each(['cp --backup=numbered .git/config backup', 'cp --preserve .git/config backup'])(
		'%s reads its source',
		(command) => {
			expect(verdict(command)).toBeNull();
		},
	);

	// install's directory mode in every spelling, never out of a value; ln's --directory is a flag.
	test.each([
		'install -d .git/x build',
		'install -vd .git/x build',
		'install --directory .git/x build',
		'install --di .git/x build',
	])('%s makes every operand a folder', (command) => {
		expect(verdict(command)).toContain(GIT_DIRECTORY);
	});
	test.each([
		'install --suffix -d .git/config backup',
		'install -S -d .git/config backup',
		'ln --directory a b',
	])('%s is not directory mode', (command) => {
		expect(verdict(command)).toBeNull();
	});

	// An ambiguous prefix takes nothing, as GNU getopt rejects it, so a word after it is read as
	// itself: here `-t.git` names a target folder.
	test('an ambiguous long prefix takes no value', () => {
		expect(verdict('cp --s -t.git a b')).toContain(GIT_DIRECTORY);
	});

	// An ambiguous prefix makes the command fail, so it is read as taking nothing (--s: sparse,
	// strip-trailing-slashes, suffix, symbolic-link), and .git/x stays a source. A command outside
	// the writer set is not parsed at all.
	test.each(['cp --s .git/x a b', 'echo -t .git x', 'cat --suffix .git x'])(
		'%s is allowed',
		(command) => {
			expect(verdict(command)).toBeNull();
		},
	);
});
