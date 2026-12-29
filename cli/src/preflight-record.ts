import type { AiddStore } from 'aidd-shared/metadata/store';
import type { RunPlan } from 'aidd-shared/plan/types';

import { type Feature } from 'aidd-shared/metadata/features';
import { checkNamedRecord } from 'aidd-shared/metadata/record-refusal';

import { explicitFeatureTarget } from './modes/coding/selection.ts';

/**
 * Settles the record a coding run names, before the run touches the project.
 *
 * A record can be named by its id or by its directory. Selection and the prompt go by directory, so
 * the plan is rewritten in place to the spelling each of them reads.
 * @param plan The run's plan.
 * @param store The project's store.
 * @param managed Whether the panel started this run. It checked the record at launch and has a row
 * that needs an ending, so a record that was blocked since is left to selection, which ends the run
 * with the same sentence and without a model call.
 * @returns Why the run must not start, or undefined when it may.
 */
export async function settleNamedRecord(
	plan: RunPlan,
	store: AiddStore,
	managed: boolean,
): Promise<string | undefined> {
	const target = plan.mode === 'coding' ? explicitFeatureTarget(plan) : undefined;
	if (target === undefined) return undefined;
	const { record, refusal } = await checkNamedRecord(store, target);
	if (record !== undefined) nameByDirectory(plan, record);
	return managed ? undefined : refusal?.sentence;
}

function nameByDirectory(plan: RunPlan, record: Feature): void {
	const directory = record.directory ?? record.id;
	if (plan.scope.feature === undefined) {
		// The scope, the prompt and the plan share this filter object; it matches the record's id.
		for (const filter of plan.scope.filters) {
			if (filter.field === 'id') filter.value = record.id;
		}
		return;
	}
	plan.scope.feature = directory;
	plan.prompt.featureFocus = { directory, value: directory };
	plan.prompt.variables.feature = directory;
}
