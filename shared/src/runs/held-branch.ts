// What state a held branch is in, in the words a lead needs before landing it.

import type { HeldRunPin } from './held-pin.ts';
import type { OpenHold } from './held-session.ts';

import { gitOutput } from '../lib/gitOutput.ts';
import { landCommand } from './land-command.ts';

/** The uncommitted source changes in a `git status --porcelain`, outside `.aidd`, which the evidence
 * copy owns. */
export function sourceChanges(porcelain: string): string[] {
	return porcelain
		.split(/\r?\n/)
		.filter((line) => line.trim() !== '')
		.filter((line) => !line.slice(3).replace(/^"/, '').startsWith('.aidd/'));
}

/**
 * Why the commits after a hold's base aren't exactly the branch's own work, checked in its worktree.
 * @param pin - The hold's pin.
 * @returns Words that follow "but", or undefined when they are.
 */
export async function heldBaseProblem(
	pin: Pick<HeldRunPin, 'base' | 'dir'>,
): Promise<string | undefined> {
	const { base, dir } = pin;
	const found = await gitOutput(dir, ['rev-parse', '--verify', `${base}^{commit}`]);
	if (found === undefined) return `commit ${base} can't be found in ${dir}`;
	const ancestor = await gitOutput(dir, ['merge-base', '--is-ancestor', base, 'HEAD']);
	if (ancestor === undefined) return `the branch in ${dir} no longer starts from ${base}`;
	const status = await gitOutput(dir, ['status', '--porcelain=v1', '--untracked-files=normal']);
	if (status === undefined) return `${dir} could not be read`;
	return sourceChanges(status).length > 0 ? `${dir} has uncommitted changes` : undefined;
}

/**
 * Whether the held worktree has its branch checked out at the held commit.
 * @param pin - The hold's pin.
 * @returns False as well when it can't be read.
 */
export async function isAtHead({ branch, dir, head }: HeldRunPin): Promise<boolean> {
	const checkedOut = (await gitOutput(dir, ['symbolic-ref', '--quiet', 'HEAD']))?.trim();
	const tip = (await gitOutput(dir, ['rev-parse', '--verify', 'HEAD']))?.trim();
	return checkedOut === `refs/heads/${branch}` && tip === head;
}

/**
 * Whether a hold is exactly as its last good step left it: its branch at the held commit, nothing
 * uncommitted, no publication cut short and no run in it.
 * @param hold - The hold.
 * @returns False as well when any of it can't be read.
 */
export async function holdIsUntouched({ pin, unpublished }: OpenHold): Promise<boolean> {
	if (unpublished === true || pin.owner !== undefined || !(await isAtHead(pin))) return false;
	const read = ['status', '--porcelain=v1', '--untracked-files=normal'];
	const status = await gitOutput(pin.dir, read);
	return status !== undefined && sourceChanges(status).length === 0;
}

function whereHeld({ pin, unpublished }: OpenHold, land: string): string {
	const { branch, dir, head } = pin;
	if (unpublished !== true) return `Earlier work is held on ${branch} at ${head}, in ${dir}.`;
	return `Work is held on ${branch} at ${head}, in ${dir}. Recording the last step's part of it was cut short; aidd finishes that when it closes the session, and if it can't, ${land} says why.`;
}

/**
 * Where a hold's work is, and whether its branch still is what the last good step left.
 * @param projectDir - The project the hold was made in.
 * @param hold - The hold.
 * @returns Sentences to show a person.
 */
export async function describeHeldBranch(projectDir: string, hold: OpenHold): Promise<string> {
	const { branch, dir, head, runId } = hold.pin;
	const land = landCommand(projectDir, runId);
	const where = whereHeld(hold, land);
	const tip = (await gitOutput(dir, ['rev-parse', '--verify', `refs/heads/${branch}`]))?.trim();
	const status = await gitOutput(dir, ['status', '--porcelain=v1', '--untracked-files=normal']);
	if (tip === undefined || status === undefined)
		return `${where} The branch could not be read, so check it before landing.`;
	const dirty = sourceChanges(status).length > 0;
	const left = [
		...(tip === head ? [] : [`commits past it, up to ${tip}`]),
		...(dirty ? ['uncommitted changes'] : []),
	];
	if (left.length === 0) return `${where} The branch is clean; after review, ${land} lands it.`;
	return `${where} The failed step left ${left.join(' and ')}. Reset the branch to that commit to land the earlier steps with ${land}, or finish it by hand.`;
}
