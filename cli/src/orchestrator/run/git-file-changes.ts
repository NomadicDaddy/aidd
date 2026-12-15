import { gitOutput } from './git-exec.ts';

export interface FileChanges {
	filesCreated: string[];
	filesEdited: string[];
}

export interface CommitPathChange {
	/** Repository-relative, exactly as git stores it: no quoting, tabs and newlines intact. */
	path: string;
	/** git's status letter: A, M, D, T and so on. */
	status: string;
}

/** One commit's changed paths, read NUL-delimited. The line form git prints quotes and escapes an
 * unusual name ("tab\there.ts") and splits on tabs, so it cannot be stored as a path. */
export async function gitCommitPathChanges(
	checkoutDir: string,
	hash: string,
): Promise<CommitPathChange[]> {
	return (await gitCommitPathChangesStrict(checkoutDir, hash)) ?? [];
}

/** gitCommitPathChanges that tells a failed read (undefined) from a commit that changed nothing
 * ([]), for a guard that must fail closed when it cannot see a commit. With `firstParent`, a merge
 * reports what it changed against its first parent, the branch it landed on: git's default
 * combined diff lists only paths that differ from every parent, so it can omit what a merge
 * brought in. */
export async function gitCommitPathChangesStrict(
	checkoutDir: string,
	hash: string,
	options: { firstParent?: boolean } = {},
): Promise<CommitPathChange[] | undefined> {
	const output = await gitOutput(checkoutDir, [
		'show',
		'-z',
		'--name-status',
		'--format=',
		'--no-renames',
		...(options.firstParent === true ? ['--diff-merges=first-parent'] : []),
		hash,
	]);
	if (output === undefined) return undefined;
	const fields = output.split('\0');
	const changes: CommitPathChange[] = [];
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const status = fields[index] ?? '';
		const path = fields[index + 1] ?? '';
		if (status !== '' && path !== '') changes.push({ path, status });
	}
	return changes;
}

// Files the iteration's own commits touched, split by git's add/modify status. Backends that do
// their file work through the shell — codex runs every edit as a bash command — emit no Write/Edit
// tool events at all, so an iteration that landed seven files across two commits recorded
// `filesEdited: []` and a run detail page showing a run that touched nothing. Git is the ground
// truth for what was actually written; used only as a fallback when the backend reported nothing,
// so backends that do report file activity keep their own (broader) accounting.
export async function gitCommitsFileChanges(
	projectDir: string,
	hashes: readonly string[],
): Promise<FileChanges> {
	const created = new Set<string>();
	const edited = new Set<string>();
	for (const hash of hashes) {
		for (const { path, status } of await gitCommitPathChanges(projectDir, hash)) {
			// A path added by one commit and modified by a later one stays a creation.
			if (status.startsWith('A')) created.add(path);
			else if (status.startsWith('D')) continue;
			else edited.add(path);
		}
	}
	return {
		filesCreated: [...created],
		filesEdited: [...edited].filter((path) => !created.has(path)),
	};
}
