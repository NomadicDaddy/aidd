// A held run's pin, kept at `<git common dir>/aidd/held/<runId>.json` from the end of the held
// write-back until the run lands. It is the one authority on what is held: the run ledger line
// carries the same pin, but it is written later, with the run summary, and is read only when this
// file is gone. It is written whole (a flushed temp file, renamed) inside the git directory, outside
// every working tree.
//
// Linked checkouts share that directory, but each has its own `.aidd` and its own checkout lease. So
// every file here names the checkout it was written from, and no other checkout may read it as its own.

import { renameWithRetry } from 'aidd-shared/lib/atomicWrite';
import { type HeldRunPin, isRecord, parseHeldPin } from 'aidd-shared/runs/held-pin';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { gitOutput } from './git-exec.ts';
import { comparablePath } from './worktree-removal.ts';

/** `<git common dir>/aidd`, shared by every worktree of the repository, or undefined when git
 * can't name it. */
export async function aiddGitDir(projectDir: string): Promise<string | undefined> {
	const common = (await gitOutput(projectDir, ['rev-parse', '--git-common-dir']))?.trim();
	if (common === undefined || common === '') return undefined;
	return join(isAbsolute(common) ? common : resolve(projectDir, common), 'aidd');
}

function tempOf(path: string): string {
	return `${path}.aidd-tmp`;
}

/** Remove the temp file a write of `path` cut short would have left. */
export async function removeTempOf(path: string): Promise<void> {
	await rm(tempOf(path), { force: true });
}

/** Write a file whole: a flushed temp file renamed over the old one. The temp name is fixed, so a
 * retry after a crash reuses what the crash left; callers hold the project's checkout lease. A write
 * that can't land leaves the old file and no temp file. */
export async function writeWhole(path: string, content: string | Uint8Array): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const temp = tempOf(path);
	const handle = await open(temp, 'w');
	try {
		await handle.writeFile(content);
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await renameWithRetry(temp, path);
	} catch (err) {
		await removeTempOf(path);
		throw err;
	}
}

/** Write a JSON file whole. */
export function writeJsonWhole(path: string, value: unknown): Promise<void> {
	return writeWhole(path, `${JSON.stringify(value, null, '\t')}\n`);
}

/** Write a JSON file that belongs to the checkout at `projectDir`. */
export function writeCheckoutFile(path: string, projectDir: string, value: object): Promise<void> {
	return writeJsonWhole(path, { ...value, project: comparablePath(projectDir) });
}

/** Read a file `writeCheckoutFile` wrote. Throws when it belongs to another checkout. */
export function parseCheckoutFile(path: string, projectDir: string, text: string): unknown {
	const value = JSON.parse(text) as unknown;
	const project = isRecord(value) ? value['project'] : undefined;
	if (typeof project !== 'string') throw new Error(`${path} does not name its checkout`);
	if (project !== comparablePath(projectDir))
		throw new Error(`${path} belongs to the checkout at ${project}; run this there`);
	return value;
}

async function heldPinPath(projectDir: string, runId: string): Promise<string | undefined> {
	const dir = await aiddGitDir(projectDir);
	return dir === undefined ? undefined : join(dir, 'held', `${runId}.json`);
}

/** Pin a held run durably; throws when it can't, so the hold is withheld rather than published. */
export async function writeHeldPinFile(projectDir: string, pin: HeldRunPin): Promise<void> {
	const path = await heldPinPath(projectDir, pin.runId);
	if (path === undefined) throw new Error('the git directory could not be found');
	await writeCheckoutFile(path, projectDir, pin);
}

/** The run's pin file, or undefined when there is none. Throws when one exists but can't be read
 * or isn't a whole pin for this run, so a caller never mistakes it for absent. */
export async function readHeldPinFile(
	projectDir: string,
	runId: string,
): Promise<HeldRunPin | undefined> {
	const path = await heldPinPath(projectDir, runId);
	if (path === undefined) return undefined;
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw err;
	}
	const pin = parseHeldPin(parseCheckoutFile(path, projectDir, text));
	if (pin?.runId !== runId)
		throw new Error(`the held pin file ${path} is not a pin for ${runId}`);
	return pin;
}

export async function removeHeldPinFile(projectDir: string, runId: string): Promise<void> {
	const path = await heldPinPath(projectDir, runId);
	if (path !== undefined) await rm(path, { force: true });
}
