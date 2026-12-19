import type { Feature } from 'aidd-shared/metadata/features';
import type { AiddStore } from 'aidd-shared/metadata/store';

import { orchestratorExitCodes } from 'aidd-shared/orchestrator/result';

/**
 * Returns to backlog every record a red gate alone parked, once a coding run ends green with a
 * completed feature and a commit in the run (parked-records-wait-on-a-named-condition, Phillip
 * #11009; narrowed to that evidence by Phillip #48435).
 *
 * A completion a failing gate kept from committing is parked as `blocked` with a `failed-gate`
 * blocking context (`waiting_approval` for a park made before `blocked` existed, until its project's
 * one-time move), and nothing used to return it: it sat until someone looked. A run
 * whose commits went through the same gate is the evidence the gate is green again. Only that kind
 * returns: a blocked-verification park, an agent's question, a record born waiting for approval
 * and a park with no kind all keep waiting for a person. Only a record parked before this run
 * started returns: one this run parked itself has had no later green, committed run (Morticia
 * #47608). The evidence is a feature the run completed and a commit in the run, both: a commit
 * alone may be another session's (Roger #47609), and a completion alone may have needed none, as a
 * verification-only completion in a project that ignores `.aidd` does (Morticia #47656). The limit:
 * a completion that needed no commit, beside another session's commit made during the run, still
 * passes, because the run can't yet tell its own commits from others' (Roger #47693). That closes
 * when run-credits-only-its-own-commits gives the run its own-commit evidence.
 * writeRunSummary calls this before the run's metadata commit, so the returned records ride in it.
 * @param deps The run's store.
 * @param plan The run's mode.
 * @param acc The run's commits, completed features, id and start.
 * @param exitCode The run's exit code.
 * @param residualDirtySourceFiles Source files it left uncommitted; any means work was not committed.
 * @returns The ids returned to backlog.
 */
export async function returnGateParkedRecords(
	deps: { store: AiddStore },
	plan: { mode: string },
	acc: {
		commitsCreated: readonly unknown[];
		completedFeatures: ReadonlySet<string>;
		runId: string;
		runStartedAt: string;
	},
	exitCode: number,
	residualDirtySourceFiles: readonly string[],
): Promise<string[]> {
	if (plan.mode !== 'coding' || exitCode !== orchestratorExitCodes.success) return [];
	if (acc.completedFeatures.size === 0 || acc.commitsCreated.length === 0) return [];
	if (residualDirtySourceFiles.length > 0) return [];
	const startedAt = Date.parse(acc.runStartedAt);
	const parked = (await deps.store.listFeatures({ includeAudit: true })).filter(
		(feature) =>
			(feature.status === 'blocked' || feature.status === 'waiting_approval') &&
			feature.blockingContext?.kind === 'failed-gate' &&
			Date.parse(feature.blockingContext.parkedAt) < startedAt,
	);
	const now = new Date().toISOString();
	for (const feature of parked) await deps.store.writeFeature(returned(feature, acc.runId, now));
	return parked.map((feature) => feature.id);
}

function returned(feature: Feature, runId: string, now: string): Feature {
	const { blockingContext, ...rest } = feature;
	// The park records a failing gate when one was seen; without one, the work simply never got
	// committed, and the note says only that (Morticia #47608).
	const commands =
		blockingContext && 'commands' in blockingContext
			? blockingContext.commands.join(', ')
			: undefined;
	const why = commands
		? `${commands} kept its completion from committing`
		: 'its completion was never committed';
	const existing: unknown = feature['notes'];
	const notes = Array.isArray(existing)
		? existing.filter((note): note is string => typeof note === 'string')
		: typeof existing === 'string'
			? [existing]
			: [];
	return {
		...rest,
		notes: [
			...notes,
			`${now.slice(0, 10)} (aidd): returned to backlog by run ${runId}, which ended green with a completed feature and a commit in the run; it had been parked because ${why}.`,
		],
		passes: false,
		status: 'backlog',
		updatedAt: now,
	};
}
