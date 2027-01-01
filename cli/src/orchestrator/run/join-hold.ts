// Joining a held run's worktree (`--hold-run`): a later step of the pipeline session that made the
// hold works on the same branch, in the same locked worktree, on top of the earlier steps. The join
// refuses unless the worktree is exactly what the last step published: the pinned branch at the
// pinned head, no uncommitted source, and no iteration file that wasn't copied. So clearing it and
// seeding it again loses nothing. It runs under the project's checkout lease, and changes nothing
// of the hold before every check has passed, except to finish a publication that was cut short.

import type { RunPlan } from 'aidd-shared/plan/types';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';

import { comparablePath } from 'aidd-shared/lib/comparablePath';
import { sourceChanges } from 'aidd-shared/runs/held-branch';
import { readHeldPinFile, writeHeldPinFile } from 'aidd-shared/runs/held-pin-file';
import { recoverPublication } from 'aidd-shared/runs/held-publication';
import { readLandings } from 'aidd-shared/runs/held-runs';
import { journalPath, readJournal } from 'aidd-shared/runs/land-journal';

import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { gitOutput } from './git-exec.ts';
import { recordAsHeldStepSees } from './held-record.ts';
import { liveOwner, ownerFor } from './hold-owner.ts';
import { clearIterations, uncopiedIterations } from './iteration-evidence.ts';
import { parseWorktreeList } from './worktree-list.ts';
import { clearWorktreeMetadata, seedWorktreeMetadata } from './worktree-metadata-session.ts';
import { holdLockReason } from './worktree-removal.ts';

export interface JoinRequest {
	holdRunId: string;
	holdSession: string;
	projectDir: string;
	runId: string;
}

async function landingGap({ holdRunId, projectDir }: JoinRequest): Promise<string | undefined> {
	if ((await readLandings(projectDir)).some((event) => event.runId === holdRunId))
		return 'it has already landed';
	const path = await journalPath(projectDir, holdRunId);
	if (path === undefined) return 'the git directory could not be found';
	return (await readJournal(path)) === 'absent' ? undefined : 'a landing of it has started';
}

// The hold's pin once any publication cut short is finished, or why there is none to join.
// A join is always a session's step, and the session may still add to the hold, so its landing
// waits for the session.
async function settledPin({
	holdRunId,
	holdSession,
	projectDir,
}: JoinRequest): Promise<HeldRunPin | string> {
	const unfinished = await recoverPublication(projectDir, holdRunId);
	if (unfinished !== undefined) {
		const paths = unfinished.stopped.map(({ path }) => path).join(', ');
		return `publishing it was cut short, and ${paths} changed since; once pipeline session ${holdSession} has ended, land run ${holdRunId} to settle it`;
	}
	return (await readHeldPinFile(projectDir, holdRunId)) ?? 'it has no held pin';
}

async function sessionGap(pin: HeldRunPin, holdSession: string): Promise<string | undefined> {
	if (pin.closedBy !== undefined) return `its session was closed (${pin.closedBy.reason})`;
	if (pin.session !== holdSession)
		return `it is open to session ${pin.session ?? 'none'}, not ${holdSession}`;
	const owner = await liveOwner(pin);
	return owner === undefined ? undefined : `run ${owner.runId} is working in it`;
}

async function worktreeGap(projectDir: string, pin: HeldRunPin): Promise<string | undefined> {
	const listing = await gitOutput(projectDir, ['worktree', 'list', '--porcelain']);
	if (listing === undefined) return 'the worktree list could not be read';
	const path = comparablePath(pin.dir);
	const entry = parseWorktreeList(listing).find((item) => item.path === path);
	if (entry?.branch !== `refs/heads/${pin.branch}`)
		return `git does not list ${pin.dir} as a worktree on ${pin.branch}`;
	if (entry.lockReason !== holdLockReason(pin.runId, pin.branch))
		return `${pin.dir} does not carry this hold's lock`;
	return entry.head === pin.head
		? undefined
		: `${pin.branch} is at ${entry.head ?? 'nothing'}, not the held head ${pin.head}`;
}

async function contentGap(pin: HeldRunPin): Promise<string | undefined> {
	const status = await gitOutput(pin.dir, [
		'status',
		'--porcelain=v1',
		'--untracked-files=normal',
	]);
	if (status === undefined) return 'its source status could not be read';
	if (sourceChanges(status).length > 0) return 'it has uncommitted source changes';
	const uncopied = await uncopiedIterations(pin.dir, pin.iterations ?? []);
	return uncopied.length === 0
		? undefined
		: `its iteration files ${uncopied.join(', ')} were never copied to the project`;
}

async function joinablePin(request: JoinRequest): Promise<HeldRunPin | string> {
	const landed = await landingGap(request);
	if (landed !== undefined) return landed;
	const pin = await settledPin(request);
	if (typeof pin === 'string') return pin;
	const gap =
		(await sessionGap(pin, request.holdSession)) ??
		(await worktreeGap(request.projectDir, pin)) ??
		(await contentGap(pin));
	return gap ?? pin;
}

/** Take the hold for this run. Throws, naming the reason, when it can't be joined. */
export async function joinHold(request: JoinRequest): Promise<HeldRunPin> {
	const pin = await joinablePin(request);
	if (typeof pin === 'string')
		throw new Error(`held run ${request.holdRunId} can't be joined: ${pin}.`);
	const joined = { ...pin, owner: await ownerFor(request.runId) };
	await writeHeldPinFile(request.projectDir, joined);
	return joined;
}

/** Join the hold and seed its worktree again for this run. The plan names the joined hold before
 * anything else can fail, so no rollback removes a worktree this run didn't make. */
export async function prepareJoinedRun(
	plan: RunPlan,
	request: JoinRequest,
): Promise<WorktreeMetadataSession> {
	const joined = await joinHold(request);
	const { base: baseSha, branch, dir } = joined;
	plan.worktree = { baseSha, branch, dir, hold: true, holdSession: request.holdSession, joined };
	console.log(`[worktree] run joined held run ${joined.runId} in ${dir} on branch ${branch}`);
	await clearIterations(dir, joined.iterations ?? []);
	await clearWorktreeMetadata(dir);
	return seedWorktreeMetadata(plan.projectDir, dir, (path, content) =>
		recordAsHeldStepSees(path, content, joined.runId),
	);
}
