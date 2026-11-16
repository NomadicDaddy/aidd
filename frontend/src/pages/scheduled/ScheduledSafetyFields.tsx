import { LaunchTargetControl } from '../../components/shared/LaunchTargetControl.tsx';
import { FieldCheckbox, FieldRow } from '../../components/ui/field.tsx';
import { compactFieldMeasureClass } from '../../lib/typography.ts';
import { useScheduledDraft } from './scheduledDraftContext.ts';
import { scheduledFormTwoColumnMeasureClass } from './scheduledFormMeasure.ts';

/**
 * What allowing unattended changes lets this target do; the amber consent appears below it once
 * ticked. One line in the ~458px safety column at 1440: two-line copy here and in the launch
 * target's hint pushed Save and its blocking reason below the 1440x900 fold (Roger #53728;
 * scheduled-tasks #34 keeps that feedback in the initial viewport).
 */
function unattendedChangesDescription(recipe: boolean, noProject: boolean): string {
	if (recipe) {
		return 'Recipes can contain mutating steps, so scheduled recipe targets always require unattended-change consent.';
	}
	if (noProject) {
		return 'Lets it change files under the applications root unattended.';
	}
	return 'Lets it change project files with no one watching.';
}

export function ScheduledSafetyFields({
	noProject,
	projectDir,
}: {
	noProject: boolean;
	projectDir?: string;
}) {
	const { draft, patch } = useScheduledDraft();
	return (
		<div
			className={`grid items-start gap-3 sm:grid-cols-2 ${scheduledFormTwoColumnMeasureClass}`}>
			{/* The launch target and the unattended toggle each say what they decide, as the Projects
			    section above does: a skill or audit target got no safety explanation at all, and
			    'Per-project defaults' said nothing of what it resolves to
			    (remediation-20261105-scheduled-new-design-sweep-p2). */}
			<FieldRow
				group
				hint={
					// An applications-root task has no project; its dispatch passes no override, so it
					// takes the configured default (Morticia #53699).
					noProject
						? 'If unset, the configured default launch target is used.'
						: 'If unset, each project uses its own launch target.'
				}
				label="Launch target">
				<LaunchTargetControl
					customBadge
					defaultScope="per-project"
					onChange={(launchTarget) => patch({ launchTarget })}
					{...(projectDir ? { projectDir } : {})}
					size="default"
					value={draft.launchTarget}
				/>
			</FieldRow>
			{/* The toggle and the consent it asks for share one cell, so the consent sits directly
			    under its toggle (auto-placed, it fell into the first column under Launch target:
			    remediation-20261105-scheduled-edit-design-sweep-p2), and the safety section takes one
			    grid row, not two, which keeps the commit row in the 1440x900 viewport (Roger #53728,
			    scheduled-tasks #34). */}
			<div className="space-y-3">
				<FieldCheckbox
					checked={draft.applyChanges}
					description={unattendedChangesDescription(
						draft.targetType === 'recipe',
						noProject,
					)}
					disabled={draft.targetType === 'recipe'}
					label="Allow changes without an operator present"
					onChange={(event) => patch({ applyChanges: event.target.checked })}
				/>
				{draft.applyChanges ? (
					<FieldCheckbox
						aria-required="true"
						checked={draft.confirmed}
						className={compactFieldMeasureClass}
						label={
							noProject
								? 'I understand this target may change files anywhere under the applications root, unattended.'
								: 'I understand this target may change project files unattended.'
						}
						onChange={(event) => patch({ confirmed: event.target.checked })}
						tone="amber"
					/>
				) : null}
			</div>
		</div>
	);
}
