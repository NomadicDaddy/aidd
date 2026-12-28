import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The files the operator keeps beside the reports, and what an empty one holds. */
const OPERATOR_FILES = [
	{ empty: '{}', name: 'owners.json' },
	{ empty: '[]', name: 'acknowledged-holds.json' },
] as const;

function isMissing(err: unknown): boolean {
	return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch (err) {
		if (isMissing(err)) return false;
		throw err;
	}
}

/**
 * Looks for the operator's files before a run writes anything. A folder that already has a history
 * had them, so a missing one was lost or the folder is the wrong one: every accepted hold would
 * read as new and every tree as unowned.
 * @param out The report folder.
 * @returns The sentence a first run's report carries; empty when both files are there.
 * @throws When the folder has a history.md and a file is missing.
 */
export async function checkOperatorFiles(out: string): Promise<string> {
	const missing: string[] = [];
	for (const { empty, name } of OPERATOR_FILES) {
		if (!(await exists(join(out, name))))
			missing.push(`${name} (\`${empty}\` when there are none)`);
	}
	if (missing.length === 0) return '';
	const files = missing.join(' and ');
	if (await exists(join(out, 'history.md')))
		throw new Error(
			`${out} has a history.md but is missing ${files}. Restore it, or check --out. Nothing was written.`,
		);
	return `First run into this folder, without ${files}, so it reads as empty. Add it before the next run, which won't start without it.`;
}

/**
 * Owners by tree name, from `<out>/owners.json` (`{ "<tree>": ["<name>", ...] }`). The map lives
 * outside the repository on purpose: several tree names are private patterns the leak guard
 * refuses in tracked files, and which name owns what is the operator's to settle. A missing file
 * means every tree reports as unowned.
 */
export async function readOwners(out: string): Promise<Record<string, string[]>> {
	let text: string;
	try {
		text = await readFile(join(out, 'owners.json'), 'utf8');
	} catch (err) {
		if (isMissing(err)) return {};
		throw err;
	}
	const parsed = JSON.parse(text) as unknown;
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
		throw new Error('owners.json: expected an object of tree name to owner names');
	const owners: Record<string, string[]> = {};
	for (const [tree, names] of Object.entries(parsed as Record<string, unknown>)) {
		if (!Array.isArray(names) || !names.every((n) => typeof n === 'string'))
			throw new Error(`owners.json: ${tree} must list owner names`);
		owners[tree] = names as string[];
	}
	return owners;
}
