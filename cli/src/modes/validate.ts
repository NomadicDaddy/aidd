import type { FeatureValidationResult } from 'aidd-shared/metadata/features';
import type { ModeContext, ModeHandler, ModeResult, SelectedWork } from 'aidd-shared/modes/types';
import type { RunPlan } from 'aidd-shared/plan/types';

import { featureValidationSummary } from 'aidd-shared/metadata/store/validation';

import { createPlanBackedMode } from './base.ts';

export function createValidateMode(plan: RunPlan): ModeHandler {
	const base = createPlanBackedMode(plan);
	// The result selectWork found, so a clean run's summary can still count the warnings it carried:
	// "no feature contract issues" read as no issues at all while roadmap problems remained (#56618).
	let validation: FeatureValidationResult | undefined;
	return {
		...base,
		name: 'validate',
		async processResult(_context, result): Promise<ModeResult> {
			const clean =
				validation === undefined
					? 'validate found no feature contract issues'
					: featureValidationSummary(validation);
			return {
				complete: result.exitCode === 0,
				summary: result.skipped
					? clean
					: `validate finished with exit code ${result.exitCode}`,
			};
		},
		async selectWork(context: ModeContext): Promise<SelectedWork> {
			validation = await context.store.validateFeatures({ includeAudit: true });
			if (validation.valid) {
				return {
					data: validation,
					description: 'All feature files satisfy the typed contract',
					id: 'validation-clean',
					kind: 'none',
				};
			}
			return {
				data: validation,
				description: `${validation.issues.length} feature contract issue(s) found`,
				id: validation.issues[0]?.id ?? 'validation-issues',
				kind: 'validation',
			};
		},
	};
}
