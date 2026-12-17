// What state a held branch is in, in the words a lead needs before landing it.

import type { HeldRunPin } from './held-pin.ts';

import { gitOutput } from '../lib/gitOutput.ts';

/** The uncommitted source changes in a `git status --porcelain`, outside `.aidd`, which the evidence
 * copy owns. */
export function sourceChanges(porcelain: string): string[] {
	return porcelain
		.split(/\r?\n/)
		.filter((line) => line.trim() !== '')
		.filter((line) => !line.slice(3).replace(/^"/, '').startsWith('.aidd/'));
}

/** Where a hold's work is, and whether its branch still is what the last good step left. */
export async function describeHeldBranch(pin: HeldRunPin): Promise<string> {
	const { branch, dir, head, runId } = pin;
	const where = `Earlier work is held on ${branch} at ${head}, in ${dir}.`;
	const tip = (await gitOutput(dir, ['rev-parse', '--verify', `refs/heads/${branch}`]))?.trim();
	const status = await gitOutput(dir, ['status', '--porcelain=v1', '--untracked-files=normal']);
	if (tip === undefined || status === undefined)
		return `${where} The branch could not be read, so check it before landing.`;
	const dirty = sourceChanges(status).length > 0;
	const left = [
		...(tip === head ? [] : [`commits past it, up to ${tip}`]),
		...(dirty ? ['uncommitted changes'] : []),
	];
	const land = `aidd land --run ${runId}`;
	if (left.length === 0) return `${where} The branch is clean; after review, ${land} lands it.`;
	return `${where} The failed step left ${left.join(' and ')}. Reset the branch to that commit to land the earlier steps with ${land}, or finish it by hand.`;
}
