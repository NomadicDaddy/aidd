// What finalizing a first hold and finalizing a joined one share: reading the branch's state, the
// guard and landing checks, the evidence copy, publishing, and keeping a worktree without holding.

import type { WorktreePlan } from 'aidd-shared/plan/types';
import type { HeldRunPin } from 'aidd-shared/runs/held-pin';
import type { PublicationSeam } from 'aidd-shared/runs/held-publication';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';
import { sourceChanges } from 'aidd-shared/runs/held-branch';
import { landCommand } from 'aidd-shared/runs/land-command';

import type { PublishResult, UnpublishedHold } from './held-publish.ts';
import type { MergeCheck } from './staged-reference-landing.ts';
import type { WorktreeFinalization } from './worktree-evidence.ts';
import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { gitOutput, gitSuccess, readGitHead } from './git-exec.ts';
import { persistRunEvidence } from './iteration-evidence.ts';
import { labelRefusedLanding, landingRefusal } from './staged-reference-landing.ts';
import { runBranchTip } from './worktree-manager.ts';

export interface HoldInput {
	/** The run stopped for a person's decision. */
	asks?: boolean | undefined;
	exitCode: number;
	/** The run's staged-reference paths; empty when the project stages none. */
	guarded: readonly string[];
	mergeCheck: MergeCheck | undefined;
	projectDir: string;
	/** Tests interrupt the publication from it. */
	seam?: PublicationSeam;
	session: WorktreeMetadataSession;
	worktree: Pick<
		WorktreePlan,
		'baseSha' | 'branch' | 'dir' | 'holdSession' | 'joined' | 'target'
	>;
}

type HoldState = { commits: number; dirty: boolean; head: string } | { unreadable: string };

/** The run id a run branch was named for (`aidd/run-<id>`). */
export function runIdOfBranch(branch: string): string {
	return branch.startsWith('aidd/run-') ? branch.slice('aidd/run-'.length) : branch;
}

export async function readHoldState(worktree: HoldInput['worktree']): Promise<HoldState> {
	const head = await runBranchTip(worktree.dir, worktree.branch);
	if (head === undefined) return { unreadable: 'the run branch could not be read' };
	const count = await gitOutput(worktree.dir, [
		'rev-list',
		'--count',
		`${worktree.baseSha}..${head}`,
	]);
	const commits = count === undefined ? Number.NaN : Number(count.trim());
	if (!Number.isInteger(commits)) return { unreadable: 'its commit count could not be read' };
	const status = await gitOutput(worktree.dir, [
		'status',
		'--porcelain=v1',
		'--untracked-files=normal',
	]);
	if (status === undefined) return { unreadable: 'its source status could not be read' };
	return { commits, dirty: sourceChanges(status).length > 0, head };
}

// A success run that kept commits it couldn't hold must not report success: nothing reached main.
function parkedIfCommitted(exitCode: number, committed: boolean): { overrideExitCode?: number } {
	return exitCode === orchestratorExitCodes.success && committed
		? { overrideExitCode: orchestratorExitCodes.mergeConflictParked }
		: {};
}

export async function copyEvidence(
	input: Pick<HoldInput, 'projectDir' | 'worktree'>,
): Promise<{ evidenceFiles: number } | { failed: string }> {
	try {
		return { evidenceFiles: await persistRunEvidence(input.projectDir, input.worktree.dir) };
	} catch (err) {
		return { failed: err instanceof Error ? err.message : String(err) };
	}
}

type EvidenceCopy = Awaited<ReturnType<typeof copyEvidence>>;

export function evidenceFields(evidence: EvidenceCopy | undefined): {
	evidenceFiles: number;
	evidencePersistFailed?: true;
} {
	if (evidence === undefined) return { evidenceFiles: 0 };
	if ('failed' in evidence) return { evidenceFiles: 0, evidencePersistFailed: true };
	return { evidenceFiles: evidence.evidenceFiles };
}

/** Keep the worktree without holding it, its evidence copied when that works. */
export async function withhold(
	input: HoldInput,
	reason: string,
	committed: boolean,
	extra: Partial<WorktreeFinalization> = {},
): Promise<WorktreeFinalization> {
	const evidence = 'evidenceFiles' in extra ? undefined : await copyEvidence(input);
	console.warn(
		`[worktree] hold withheld: ${reason}; kept ${input.worktree.branch} at ${input.worktree.dir}, nothing merged.`,
	);
	return {
		...evidenceFields(evidence),
		mergeStatus: 'withheld',
		withheldReason: reason,
		...extra,
		...parkedIfCommitted(input.exitCode, committed),
	};
}

export function withholdFailedEvidence(
	input: HoldInput,
	failed: string,
	committed: boolean,
): Promise<WorktreeFinalization> {
	return withhold(input, `its evidence copy failed (${failed})`, committed, {
		evidenceFiles: 0,
		evidencePersistFailed: true,
	});
}

// The in-run guard must have checked exactly the head being pinned whenever paths are guarded.
function guardEvidenceGap(input: HoldInput, head: string): string | undefined {
	const { guarded, mergeCheck } = input;
	if (mergeCheck === undefined) {
		return guarded.length > 0 ? 'the staged-reference guard evidence is missing' : undefined;
	}
	return mergeCheck.tip === head
		? undefined
		: 'the run branch moved past the commit the staged-reference guard checked';
}

/** The checks a hold runs before it pins anything: the staged-reference guard's evidence, and the
 * landing check `aidd land` will run again. A failed landing check takes the existing park.
 * @param input The finalization.
 * @param head The branch tip to hold.
 * @param guarded The paths the landing check refuses: the run's own, and for a joined hold also
 * those its earlier steps guarded. */
export async function holdRefusal(
	input: HoldInput,
	head: string,
	guarded: readonly string[],
): Promise<undefined | WorktreeFinalization> {
	const { projectDir, worktree } = input;
	const evidenceGap = guardEvidenceGap(input, head);
	if (evidenceGap !== undefined) return withhold(input, evidenceGap, true);
	if (guarded.length === 0) return undefined;
	const live = await readGitHead(projectDir);
	if (live === undefined)
		return withhold(input, 'the project branch tip could not be read', true);
	const refusal = await landingRefusal(projectDir, live, head, guarded);
	if (refusal === undefined) return undefined;
	if ('reason' in refusal) return withhold(input, refusal.reason, true);
	const refused = await labelRefusedLanding(projectDir, live, head, refusal.touched, false);
	if (refused === undefined)
		return withhold(input, 'the refused landing could not be labeled', true);
	return withhold(input, 'its commits touch staged-reference paths', true, {
		landingRefusal: { branch: worktree.branch, dir: worktree.dir, refused },
		mergeStatus: 'refused',
	});
}

// A hold that published nothing unlocks again, so no worktree says "held for review" when aidd land
// can't find it. A joined run never does: the hold was there before it.
export async function releaseHold(input: HoldInput): Promise<void> {
	if (input.worktree.joined !== undefined) return;
	await gitSuccess(input.projectDir, ['worktree', 'unlock', input.worktree.dir]);
}

// Why a publication that didn't finish withholds the hold. One that stopped partway is still a hold:
// it keeps its lock, and `aidd land` finishes it. One that changed nothing is released.
async function withholdUnpublished(
	input: HoldInput,
	pin: HeldRunPin,
	published: UnpublishedHold,
	evidence: { evidenceFiles: number },
): Promise<WorktreeFinalization> {
	if ('pending' in published) {
		// A session's later steps may still add to the hold, so its landing waits for the session.
		const session = input.worktree.holdSession;
		const finish =
			session === undefined
				? `finish it with ${landCommand(input.projectDir, pin.runId)}`
				: `once pipeline session ${session} has ended, land run ${pin.runId} to finish it`;
		const reason = `publishing the hold stopped (${published.pending}); ${finish}`;
		return withhold(input, reason, true, evidence);
	}
	await releaseHold(input);
	if ('conflicted' in published) {
		return withhold(input, 'a metadata conflict', true, {
			...evidence,
			metadataConflict: published.conflicted,
		});
	}
	const reason = `the hold could not be published (${published.failed})`;
	return withhold(input, reason, true, evidence);
}

/** What publishing made of the hold: held at the pin, or withheld. */
export async function publishedOutcome(
	input: HoldInput,
	pin: HeldRunPin,
	published: PublishResult,
	evidence: { evidenceFiles: number },
): Promise<WorktreeFinalization> {
	if (!('applied' in published)) return withholdUnpublished(input, pin, published, evidence);
	console.log(
		`[worktree] held ${pin.branch} at ${pin.head} in locked worktree ${pin.dir} for review; main unchanged; applied ${published.applied} metadata file(s).`,
	);
	return {
		...evidence,
		held: published.pin,
		mergeStatus: 'held',
		metadataApplied: published.applied,
		...parkedIfCommitted(input.exitCode, true),
	};
}
