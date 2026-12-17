// What state a held branch is in, in the words a lead needs before landing it.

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
