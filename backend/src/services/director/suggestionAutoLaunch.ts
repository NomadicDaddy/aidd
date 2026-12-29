import type { DirectorAutoLaunchSkipped, DirectorCycleAutoLaunch } from 'aidd-shared';
import type { ResolvedDirectorSuggestionsAutoLaunchConfig } from 'aidd-shared/config/types';

import type { WebDatabase } from '../../db/client.ts';
import type { WebSocketHub } from '../../webSocketHub.ts';
import type { PreservedAutoLaunchBounds } from './autoLaunchDecision.ts';
import type { AutoLaunchCandidate } from './suggestionAutoLaunchBounds.ts';
import type { ProjectFactsSource } from './suggestionAutoLaunchFacts.ts';
import type { DirectorSuggestionLaunch } from './suggestionService.ts';

import { webLogger } from '../../logger.ts';
import { RecordRefusedError } from '../errors.ts';
import { claimAutoLaunchDecision, finalizeAutoLaunchDecision } from './autoLaunchDecision.ts';
import { broadcastCycle } from './cyclePersistence.ts';
import {
	intrinsicRefusal,
	projectRefusal,
	quotaRefusal,
	refusalFor,
	reorderSkipped,
	siblingRefusal,
} from './suggestionAutoLaunchBounds.ts';
import { ProjectFactsCache } from './suggestionAutoLaunchFacts.ts';
import {
	type CycleAutoLaunchProgress,
	emptyAutoLaunchProgress,
	readCycleAutoLaunchProgress,
} from './suggestionAutoLaunchProgress.ts';
import { SuggestionClaimLostError } from './suggestionService.ts';

/**
 * The Director starting its own suggestions at the end of an automatic cycle.
 *
 * This is the bounded suggestion decision inside Director autopilot. Its bounds in
 * `suggestionAutoLaunchBounds.ts` are the whole of the decision: nothing evaluated after them may
 * widen what they found eligible, so the blast radius of an automatic cycle is exactly what the
 * bounds describe.
 *
 * Never throws. The cycle has already completed and been persisted by the time this runs; a failure
 * to start follow-on work must not retroactively spoil the cycle that produced it.
 */

export interface SuggestionAutoLaunchDeps extends ProjectFactsSource {
	/** The bounds in force, read fresh per cycle so a Settings change applies without a restart. */
	config: ResolvedDirectorSuggestionsAutoLaunchConfig;
	/** The install-wide dirty-file ceiling that ordinary run preflight already honours. */
	dirtyTreeThreshold: number;
	launch(suggestionId: string): Promise<DirectorSuggestionLaunch>;
	/** Suggestions still pending from this cycle, in the cycle's own rank order. */
	listPending(cycleId: string): Promise<AutoLaunchCandidate[]>;
	/**
	 * Reads the cycle's durable launch progress: the quota earlier dispatches spent, the projects
	 * they hold, the launches their outcome is known for. Optional so a harness without a database
	 * can omit it; `runCycleAutoLaunch` always supplies the suggestion-table reader, so every
	 * dispatch in production recovers rather than resets.
	 */
	readProgress?(cycleId: string): Promise<CycleAutoLaunchProgress>;
}

export interface CycleAutoLaunchRunnerDeps {
	db: WebDatabase;
	hub: WebSocketHub;
	/**
	 * Built per cycle rather than once at construction, so a bound edited in Settings applies to
	 * the next cycle without restarting the panel.
	 */
	resolveDeps: () => SuggestionAutoLaunchDeps;
}

/**
 * Claims a cycle's auto-launch decision and dispatches it.
 *
 * Fired by the cycle executor once results are persisted, and again by `reconcileStaleCycles` at
 * startup for every cycle whose decision the last process did not close. Both callers run exactly
 * this, because the decision to proceed is not theirs: it is the compare-and-set in
 * `claimAutoLaunchDecision`. A person's cycle, a failed one, one already finalized, one completed
 * while auto-launch was off, and one another dispatch is holding all fail to claim, and this
 * returns having started nothing — which is also what makes it idempotent.
 *
 * @param deps The database, the broadcast hub, and a builder for the launcher's own collaborators.
 * @param cycleId The cycle whose decision is being dispatched.
 */
export async function runCycleAutoLaunch(
	deps: CycleAutoLaunchRunnerDeps,
	cycleId: string,
): Promise<void> {
	try {
		const claim = await claimAutoLaunchDecision(deps.db, cycleId, Date.now());
		if (!claim.claimed) return;
		const outcome = await autoLaunchCycleSuggestions(
			withProgressReader(boundedBy(deps.resolveDeps(), claim.bounds), deps.db),
			cycleId,
		);
		// Finalized whatever the answer was, including the empty one. An unclosed claim is an
		// obligation the next startup would pick up again, and a cycle whose suggestions have
		// already been considered must not be considered a second time.
		await finalizeAutoLaunchDecision(deps.db, cycleId, outcome);
		// Re-announced so Recent Cycles picks the record up without waiting for a poll. The cycle's
		// status and stage are unchanged; only what it started afterwards is new. Nothing to
		// announce when auto-launch is off — there is no record for a reader to pick up.
		if (outcome !== null) broadcastCycle(deps.hub, cycleId, 'completed', 'completed');
	} catch (err) {
		// The claim stays open. It is dated, so the next startup finds it stale and dispatches the
		// cycle rather than leaving it stranded on a failure nobody was watching.
		webLogger.warn({ cycleId, err }, 'Recording Director suggestion auto-launch failed');
	}
}

/**
 * The launcher's collaborators, judged under the bounds the cycle was completed with.
 *
 * A cycle finished last night proposed work that last night's rules found acceptable. If the
 * dispatch reads today's Settings instead, raising the risk ceiling this morning retroactively
 * makes last night's riskier suggestions launchable — work an operator never approved under the
 * rules in force when it was proposed. The snapshot wins where there is one; the live bounds serve
 * only rows that predate it.
 *
 * @param deps The collaborators as the panel wires them, carrying the live bounds.
 * @param preserved The bounds recorded when the cycle completed, or null when none were.
 * @returns The collaborators to judge this cycle with.
 */
function boundedBy(
	deps: SuggestionAutoLaunchDeps,
	preserved: null | PreservedAutoLaunchBounds,
): SuggestionAutoLaunchDeps {
	if (preserved === null) return deps;
	return {
		...deps,
		config: preserved.config,
		dirtyTreeThreshold: preserved.dirtyTreeThreshold,
	};
}

/**
 * Guarantees the dispatch reads durable progress, defaulting the reader to the suggestion table.
 * A recovered dispatch must inherit the quota its predecessor spent and the projects it holds, or
 * recovery would exceed `maxPerCycle`, take a second project a launch already claimed, and erase
 * the earlier launches from the record.
 *
 * @param deps The collaborators, bounds already applied.
 * @param db The web database the reader reads.
 * @returns Collaborators that always read progress.
 */
function withProgressReader(
	deps: SuggestionAutoLaunchDeps,
	db: WebDatabase,
): SuggestionAutoLaunchDeps {
	if (deps.readProgress) return deps;
	return { ...deps, readProgress: (cycleId) => readCycleAutoLaunchProgress(db, cycleId) };
}

/**
 * Considers one completed automatic cycle's pending suggestions and launches what the bounds allow.
 *
 * @param deps The collaborators and the bounds in force.
 * @param cycleId The cycle whose suggestions are being considered.
 * @returns What was launched and what was passed over, or null when auto-launch is switched off —
 * the one case where there is genuinely nothing to tell an operator, because they turned it off.
 */
export async function autoLaunchCycleSuggestions(
	deps: SuggestionAutoLaunchDeps,
	cycleId: string,
): Promise<DirectorCycleAutoLaunch | null> {
	if (!deps.config.enabled) return null;
	try {
		return await considerAndLaunch(deps, cycleId);
	} catch (err) {
		// Reaching here means a collaborator failed outright — the project list, a git read, the
		// suggestion query. The cycle stands and the suggestions stay pending for a person, but the
		// failure is recorded on the cycle rather than only logged: an operator cannot act on "the
		// launcher never got to ask" if it looks exactly like auto-launch being switched off.
		webLogger.warn({ cycleId, err }, 'Director suggestion auto-launch failed');
		return {
			error: err instanceof Error ? err.message : String(err),
			launched: [],
			skipped: [],
		};
	}
}

async function considerAndLaunch(
	deps: SuggestionAutoLaunchDeps,
	cycleId: string,
): Promise<DirectorCycleAutoLaunch> {
	// Inherited before anything is considered: the quota earlier dispatches spent, the projects
	// they hold, and the launches the record must keep. A recovered dispatch continues a half-done
	// cycle; a blank slate would re-count its places and re-claim its projects.
	const progress = (await deps.readProgress?.(cycleId)) ?? emptyAutoLaunchProgress();
	const candidates = await deps.listPending(cycleId);
	// A dismissed suggestion — whether an operator rejected it or the per-cycle retire sweep stood
	// it down — is not pending, so it is already absent here. There is deliberately no branch on
	// `dismissedBy`: both kinds are out for the same reason, and a branch would imply otherwise.
	const skipped: DirectorAutoLaunchSkipped[] = [];
	const eligible: AutoLaunchCandidate[] = [];
	const facts = new ProjectFactsCache(deps);
	const claimedProjects = progress.claimedProjects;

	// The scan decides eligibility and nothing else. The per-cycle ceiling is applied by whichever
	// terminal path runs below, against the count that path can honestly report: a candidate refused
	// here for a quota it never consumed is how the record came to say a cycle had launched its
	// limit when it had launched nothing at all.
	//
	// The cost of that is a dirty-tree read for candidates the ceiling will turn away. It is bounded
	// by the number of distinct projects rather than the number of suggestions, because the cache
	// below answers per project, so it is a handful of `git status` calls in exchange for a quota
	// that means what it says.
	for (const candidate of candidates) {
		const refusal =
			intrinsicRefusal(candidate, deps.config) ??
			projectRefusal(
				candidate,
				await facts.read(candidate.projectId ?? ''),
				deps.dirtyTreeThreshold,
			) ??
			siblingRefusal(candidate, claimedProjects);
		if (refusal) {
			skipped.push(refusal);
			continue;
		}
		eligible.push(candidate);
		// Claimed the moment it becomes eligible, not the moment it launches. That is what makes
		// `eligible` hold at most one candidate per project, and therefore what makes it impossible
		// for the launch loop to start two agents in one working tree no matter how its quota
		// arithmetic works out or which of its launches fail.
		if (candidate.projectId !== null) claimedProjects.add(candidate.projectId);
	}

	if (eligible.length === 0) return { launched: [...progress.launched], skipped };
	return await launchEligible(deps, cycleId, candidates, eligible, skipped, progress);
}

// A lost claim means somebody launched or dismissed it in the seconds since the read, and a refused
// record can't be built now. Both are guards working, not faults, so only the rest is a failure.
function launchRefusal(candidate: AutoLaunchCandidate, err: unknown): DirectorAutoLaunchSkipped {
	if (err instanceof SuggestionClaimLostError)
		return refusalFor(candidate, 'claim_lost', 'It stopped being pending before it started.');
	if (err instanceof RecordRefusedError)
		return refusalFor(candidate, 'record_refused', err.message);
	return refusalFor(candidate, 'launch_failed', `The launch failed: ${String(err)}`);
}

async function launchEligible(
	deps: SuggestionAutoLaunchDeps,
	cycleId: string,
	candidates: AutoLaunchCandidate[],
	eligible: AutoLaunchCandidate[],
	skipped: DirectorAutoLaunchSkipped[],
	progress: CycleAutoLaunchProgress,
): Promise<DirectorCycleAutoLaunch> {
	const launched: DirectorCycleAutoLaunch['launched'] = [...progress.launched];
	for (const candidate of eligible) {
		// Counted against launches that actually happened rather than candidates considered, so a
		// lost claim or failed launch gives its place back. Places taken before this dispatch count
		// too: `launched` begins as the restored history, and `reservations` are claimed rows whose
		// outcome is still unknown.
		const taken = launched.length + progress.reservations;
		const quota = quotaRefusal(candidate, taken, deps.config.maxPerCycle);
		if (quota) {
			skipped.push(quota);
			continue;
		}
		try {
			const result = await deps.launch(candidate.id);
			// A session counts as one of this cycle's places, exactly like a run. That is the whole
			// of "maxPerCycle counts sessions": the ceiling is measured against `launched`, and a
			// recipe that started puts one entry in it however many steps it goes on to run.
			launched.push(
				result.kind === 'run'
					? {
							kind: 'run',
							runId: result.runId,
							suggestionId: candidate.id,
							title: candidate.title,
						}
					: {
							kind: 'pipeline',
							pipelineSessionId: result.pipelineSessionId,
							suggestionId: candidate.id,
							title: candidate.title,
						},
			);
			webLogger.info(
				{
					cycleId,
					started: result.kind === 'run' ? result.runId : result.pipelineSessionId,
					suggestionId: candidate.id,
				},
				'Director auto-launched a suggestion',
			);
		} catch (err) {
			const refusal = launchRefusal(candidate, err);
			if (refusal.code === 'launch_failed') {
				webLogger.warn({ cycleId, err, suggestionId: candidate.id }, 'Auto-launch failed');
			}
			skipped.push(refusal);
		}
	}
	return { launched, skipped: reorderSkipped(skipped, candidates) };
}
