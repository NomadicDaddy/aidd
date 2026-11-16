import { LaunchTargetControl } from '../../components/shared/LaunchTargetControl.tsx';
import { FieldCheckbox, FieldRow } from '../../components/ui/field.tsx';
import { cn } from '../../lib/cn.ts';
import { compactFieldMeasureClass } from '../../lib/typography.ts';
import { useScheduledDraft } from './scheduledDraftContext.ts';
import { scheduledFormTwoColumnMeasureClass } from './scheduledFormMeasure.ts';

/** What allowing unattended changes lets this target do; the amber consent below confirms it. */
function unattendedChangesDescription(recipe: boolean, noProject: boolean): string {
	if (recipe) {
		return 'Recipes can contain mutating steps, so scheduled recipe targets always require unattended-change consent.';
	}
	if (noProject) {
		return 'Lets the target change files anywhere under the applications root with no one watching. You confirm it in a second step.';
	}
	return 'Lets the target change project files with no one watching. You confirm it in a second step.';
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
						? 'With no target set here, the task uses the configured default launch target.'
						: 'With no target set here, each project runs on its own configured launch target.'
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
			<FieldCheckbox
				checked={draft.applyChanges}
				description={unattendedChangesDescription(draft.targetType === 'recipe', noProject)}
				disabled={draft.targetType === 'recipe'}
				label="Allow changes without an operator present"
				onChange={(event) => patch({ applyChanges: event.target.checked })}
			/>
			{/* sm:col-start-2: the consent sits directly under the toggle that asks for it. Auto-placed,
			    it fell into the first column under Launch target
			    (remediation-20261105-scheduled-edit-design-sweep-p2). */}
			{draft.applyChanges ? (
				<FieldCheckbox
					aria-required="true"
					checked={draft.confirmed}
					className={cn(compactFieldMeasureClass, 'sm:col-start-2')}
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
	);
}
