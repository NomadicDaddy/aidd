// Finalizing a `--hold` run that kept its work. It never merges back: a run with commits beyond its
// base locks its worktree first, then copies its evidence, and publishes its metadata under the held
// rule together with the pin {branch, head, base, guarded} `aidd land` lands. A run with nothing beyond its
// base has nothing to hold. Any precondition it can't meet keeps the worktree as `withheld`, never
// `held`, and never falls through to a merge.

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

import type { PublicationSeam } from './held-publication.ts';
import type { MergeCheck } from './staged-reference-landing.ts';
import type { HeldPin, WorktreeFinalization } from './worktree-evidence.ts';
import type { WorktreeMetadataSession } from './worktree-metadata-session.ts';

import { gitOutput, gitSuccess, readGitHead } from './git-exec.ts';
import { publishHeldRun, type UnpublishedHold } from './held-publish.ts';
import { labelRefusedLanding, landingRefusal } from './staged-reference-landing.ts';
import { persistRunEvidence } from './worktree-evidence.ts';
import { runBranchTip } from './worktree-manager.ts';
import {
	detectWorktreeMetadataConflicts,
	writeBackWorktreeMetadata,
} from './worktree-metadata-session.ts';
import { holdLockReason, removeRunWorktree } from './worktree-removal.ts';

export interface HoldInput {
	exitCode: number;
	/** The run's staged-reference paths; empty when the project stages none. */
	guarded: readonly string[];
	mergeCheck: MergeCheck | undefined;
	projectDir: string;
	/** Tests interrupt the publication from it. */
	seam?: PublicationSeam;
	session: WorktreeMetadataSession;
	worktree: { baseSha: string; branch: string; dir: string };
}

type HoldState = { commits: number; dirty: boolean; head: string } | { unreadable: string };

/** The run id a run branch was named for (`aidd/run-<id>`). */
export function runIdOfBranch(branch: string): string {
	return branch.startsWith('aidd/run-') ? branch.slice('aidd/run-'.length) : branch;
}

// Uncommitted source changes, outside `.aidd` (which the evidence copy owns).
function sourceChanges(porcelain: string): string[] {
	return porcelain
		.split(/\r?\n/)
		.filter((line) => line.trim() !== '')
		.filter((line) => !line.slice(3).replace(/^"/, '').startsWith('.aidd/'));
}

async function readHoldState(worktree: HoldInput['worktree']): Promise<HoldState> {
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

async function copyEvidence(
	input: HoldInput,
): Promise<{ evidenceFiles: number } | { failed: string }> {
	try {
		return { evidenceFiles: await persistRunEvidence(input.projectDir, input.worktree.dir) };
	} catch (err) {
		return { failed: err instanceof Error ? err.message : String(err) };
	}
}

type EvidenceCopy = Awaited<ReturnType<typeof copyEvidence>>;

function evidenceFields(evidence: EvidenceCopy | undefined): {
	evidenceFiles: number;
	evidencePersistFailed?: true;
} {
	if (evidence === undefined) return { evidenceFiles: 0 };
	if ('failed' in evidence) return { evidenceFiles: 0, evidencePersistFailed: true };
	return { evidenceFiles: evidence.evidenceFiles };
}

/** Keep the worktree without holding it, its evidence copied when that works. */
async function withhold(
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

function withholdFailedEvidence(
	input: HoldInput,
	failed: string,
	committed: boolean,
): Promise<WorktreeFinalization> {
	return withhold(input, `its evidence copy failed (${failed})`, committed, {
		evidenceFiles: 0,
		evidencePersistFailed: true,
	});
}

/** Finalize a `--hold` run that kept its work (success or flailing). */
export async function finalizeHeldWorktree(input: HoldInput): Promise<WorktreeFinalization> {
	const state = await readHoldState(input.worktree);
	if ('unreadable' in state) return withhold(input, state.unreadable, true);
	if (state.commits === 0) return finalizeNothingToHold(input, state.dirty);
	const refused = await holdRefusal(input, state.head);
	return refused ?? holdBranch(input, state.head);
}

// No commits beyond base: nothing to hold. Its metadata goes back and its worktree is removed,
// unless it left source changes it never committed, which are kept for a person.
async function finalizeNothingToHold(
	input: HoldInput,
	dirty: boolean,
): Promise<WorktreeFinalization> {
	if (dirty) return withhold(input, 'the run left uncommitted source changes', false);
	const evidence = await copyEvidence(input);
	if ('failed' in evidence) return withholdFailedEvidence(input, evidence.failed, false);
	const written = await writeBack(input);
	if ('metadataConflict' in written)
		return withhold(input, 'a metadata conflict', false, { ...evidence, ...written });
	await removeRunWorktree(input.projectDir, input.worktree);
	console.log(
		`[worktree] hold: no commits beyond base, nothing to hold; applied ${written.metadataApplied} metadata file(s).`,
	);
	return { ...evidence, mergeStatus: 'noop', metadataApplied: written.metadataApplied };
}

async function writeBack(
	input: HoldInput,
): Promise<{ metadataApplied: number } | { metadataConflict: string[] }> {
	const { projectDir, session, worktree } = input;
	const early = await detectWorktreeMetadataConflicts(projectDir, worktree.dir, session);
	if (early.length > 0) return { metadataConflict: early };
	const result = await writeBackWorktreeMetadata(projectDir, worktree.dir, session);
	return 'conflicted' in result
		? { metadataConflict: result.conflicted }
		: { metadataApplied: result.applied.length };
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
 * landing check `aidd land` will run again. A failed landing check takes the existing park. */
async function holdRefusal(
	input: HoldInput,
	head: string,
): Promise<undefined | WorktreeFinalization> {
	const { guarded, projectDir, worktree } = input;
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
		return withhold(input, 'the refused landing could not be labelled', true);
	return withhold(input, 'its commits touch staged-reference paths', true, {
		landingRefusal: { branch: worktree.branch, dir: worktree.dir, refused },
		mergeStatus: 'refused',
	});
}

// Lock first, so nothing removes the worktree from here on; then evidence, then the held write-back.
async function holdBranch(input: HoldInput, head: string): Promise<WorktreeFinalization> {
	const { projectDir, worktree } = input;
	const pin: HeldPin = {
		base: worktree.baseSha,
		branch: worktree.branch,
		dir: worktree.dir,
		guarded: [...input.guarded],
		head,
		runId: runIdOfBranch(worktree.branch),
	};
	const reason = holdLockReason(pin.runId, pin.branch);
	if (!(await gitSuccess(projectDir, ['worktree', 'lock', '--reason', reason, worktree.dir])))
		return withhold(input, 'git worktree lock failed', true);
	const evidence = await copyEvidence(input);
	if ('failed' in evidence) {
		await releaseHold(input);
		return withholdFailedEvidence(input, evidence.failed, true);
	}
	return publishHold(input, pin, evidence);
}

// A hold that published nothing unlocks again, so no worktree says "held for review" when aidd land
// can't find it.
async function releaseHold(input: HoldInput): Promise<void> {
	await gitSuccess(input.projectDir, ['worktree', 'unlock', input.worktree.dir]);
}

// Why a publication that didn't finish withholds the hold. One that stopped partway is still a hold:
// it keeps its lock, and `aidd land` finishes it. One that changed nothing is released.
async function withholdUnpublished(
	input: HoldInput,
	pin: HeldPin,
	published: UnpublishedHold,
	evidence: { evidenceFiles: number },
): Promise<WorktreeFinalization> {
	if ('pending' in published) {
		const finish = `aidd land --project-dir ${input.projectDir} --run ${pin.runId}`;
		const reason = `publishing the hold stopped (${published.pending}); finish it with ${finish}`;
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

// The records and the pin are published together.
async function publishHold(
	input: HoldInput,
	pin: HeldPin,
	evidence: { evidenceFiles: number },
): Promise<WorktreeFinalization> {
	const { projectDir, seam, session, worktree } = input;
	const worktreeDir = worktree.dir;
	const published = await publishHeldRun({ pin, projectDir, seam, session, worktreeDir });
	if (!('applied' in published)) return withholdUnpublished(input, pin, published, evidence);
	console.log(
		`[worktree] held ${pin.branch} at ${pin.head} in locked worktree ${pin.dir} for review; main unchanged; applied ${published.applied} metadata file(s).`,
	);
	return {
		...evidence,
		held: pin,
		mergeStatus: 'held',
		metadataApplied: published.applied,
		...parkedIfCommitted(input.exitCode, true),
	};
}
