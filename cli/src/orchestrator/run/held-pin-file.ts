// A held run's pin, kept at `<git common dir>/aidd/held/<runId>.json` from the end of the held
// write-back until the run lands. It is the one authority on what is held: the run ledger line
// carries the same pin, but it is written later, with the run summary, and is read only when this
// file is gone. It is written whole (a flushed temp file, renamed) inside the git directory, outside
// every working tree.

import { type HeldRunPin, parseHeldPin } from 'aidd-shared/runs/held-runs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { gitOutput } from './git-exec.ts';

/** `<git common dir>/aidd`, shared by every worktree of the repository, or undefined when git
 * can't name it. */
export async function aiddGitDir(projectDir: string): Promise<string | undefined> {
	const common = (await gitOutput(projectDir, ['rev-parse', '--git-common-dir']))?.trim();
	if (common === undefined || common === '') return undefined;
	return join(isAbsolute(common) ? common : resolve(projectDir, common), 'aidd');
}

/** Write a file whole: a flushed temp file renamed over the old one. The temp name is fixed, so a
 * retry after a crash reuses what the crash left; callers hold the project's checkout lease. */
export async function writeWhole(path: string, content: string | Uint8Array): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const temp = `${path}.aidd-tmp`;
	const handle = await open(temp, 'w');
	try {
		await handle.writeFile(content);
		await handle.sync();
	} finally {
		await handle.close();
	}
	await rename(temp, path);
}

/** Write a JSON file whole. */
export function writeJsonWhole(path: string, value: unknown): Promise<void> {
	return writeWhole(path, `${JSON.stringify(value, null, '\t')}\n`);
}

async function heldPinPath(projectDir: string, runId: string): Promise<string | undefined> {
	const dir = await aiddGitDir(projectDir);
	return dir === undefined ? undefined : join(dir, 'held', `${runId}.json`);
}

/** Pin a held run durably; throws when it can't, so the hold is withheld rather than published. */
export async function writeHeldPinFile(projectDir: string, pin: HeldRunPin): Promise<void> {
	const path = await heldPinPath(projectDir, pin.runId);
	if (path === undefined) throw new Error('the git directory could not be found');
	await writeJsonWhole(path, pin);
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
	const pin = parseHeldPin(JSON.parse(text));
	if (pin?.runId !== runId)
		throw new Error(`the held pin file ${path} is not a pin for ${runId}`);
	return pin;
}

export async function removeHeldPinFile(projectDir: string, runId: string): Promise<void> {
	const path = await heldPinPath(projectDir, runId);
	if (path !== undefined) await rm(path, { force: true });
}
