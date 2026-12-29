import { default as Send } from 'lucide-react/dist/esm/icons/send';
import { useId } from 'react';

import type { RecipeDefinition } from '../../api/types.ts';
import type { LaunchTargetValue } from '../../api/types/launchDefaults.ts';
import type { RecipeLaunchProject, RecipeRecordRefusal } from './recipe-launch.ts';

import { HoldForReviewField } from '../../components/shared/HoldForReviewField.tsx';
import { LaunchTargetControl } from '../../components/shared/LaunchTargetControl.tsx';
import { Button } from '../../components/ui/button.tsx';
import { DialogBody, DialogFooter } from '../../components/ui/dialog.tsx';
import { cn } from '../../lib/cn.ts';
import { fieldErrorClass } from '../../lib/formStyles.ts';
import { toneText } from '../../lib/tones.ts';
import { RecipeLaunchFields } from './RecipeLaunchFields.tsx';
import { RecipeProjectField } from './RecipeProjectField.tsx';
import { RecipeScheduleAction } from './RecipeScheduleAction.tsx';

interface RecipeLaunchFormProps {
	compact: boolean;
	hold: boolean;
	launchBlockedBy: null | string;
	launchPending: boolean;
	launchTarget: LaunchTargetValue;
	layout: 'dialog' | 'inline';
	onClose: () => void;
	onHoldChange: (hold: boolean) => void;
	onLaunch: () => void;
	onLaunchTargetChange: (value: LaunchTargetValue) => void;
	onProjectChange: (projectDir: string) => void;
	parameters: Record<string, string>;
	projectDir: string;
	projects: RecipeLaunchProject[];
	recipe: RecipeDefinition;
	/** Why the last launch was refused over the record it names. */
	recordRefusal?: null | RecipeRecordRefusal | undefined;
	setParameters: (update: (current: Record<string, string>) => Record<string, string>) => void;
}

interface RecipeHoldFieldProps {
	hold: boolean;
	onChange: (hold: boolean) => void;
	recipe: RecipeDefinition;
}

/** Offered unless the recipe only writes .aidd, which leaves nothing to hold. */
function RecipeHoldField({ hold, onChange, recipe }: RecipeHoldFieldProps) {
	if (recipe.metadataOnly === true) return null;
	return <HoldForReviewField checked={hold} onChange={onChange} option={recipe.holdOption} />;
}

/**
 * The shared operator form for both ways into recipe launch.
 *
 * The surrounding Card or Dialog owns the heading and width. This component owns every field,
 * breakpoint, readiness message, and action, so entering from a recipe row or its detail page
 * cannot silently change what is configured or how the operator backs out.
 */
// A record the recipe's own steps name has no field to stand beside.
function FieldlessRefusal({ refusal }: { refusal: null | RecipeRecordRefusal | undefined }) {
	if (refusal?.parameter !== null) return null;
	return (
		<p className={fieldErrorClass} role="alert">
			{refusal.message}
		</p>
	);
}

export function RecipeLaunchForm({
	compact,
	hold,
	launchBlockedBy,
	launchPending,
	launchTarget,
	layout,
	onClose,
	onHoldChange,
	onLaunch,
	onLaunchTargetChange,
	onProjectChange,
	parameters,
	projectDir,
	projects,
	recipe,
	recordRefusal,
	setParameters,
}: RecipeLaunchFormProps) {
	const readinessId = useId();
	const fields = (
		<>
			<div className={cn('grid gap-3', !compact && '@min-[32rem]:grid-cols-2')}>
				<RecipeProjectField
					onChange={onProjectChange}
					projectDir={projectDir}
					projects={projects}
				/>
				<RecipeLaunchFields
					parameters={parameters}
					recipe={recipe}
					recordRefusal={recordRefusal}
					setParameters={setParameters}
				/>
			</div>
			<FieldlessRefusal refusal={recordRefusal} />
			<LaunchTargetControl
				label="Launch target"
				onChange={onLaunchTargetChange}
				projectDir={projectDir}
				size="default"
				value={launchTarget}
			/>
			<RecipeHoldField hold={hold} onChange={onHoldChange} recipe={recipe} />
		</>
	);
	const actions = (
		<>
			<RecipeScheduleAction hold={hold} recipe={recipe} />
			<div className="grid gap-2 sm:justify-items-end">
				<div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
					<Button onClick={onClose} variant="secondary">
						Cancel
					</Button>
					<Button
						aria-describedby={launchBlockedBy ? readinessId : undefined}
						disabled={launchPending || launchBlockedBy !== null}
						onClick={onLaunch}
						variant="primary">
						<Send className="h-4 w-4" />
						Start Session
					</Button>
				</div>
				{launchBlockedBy ? (
					<p className={`text-xs ${toneText.amber}`} id={readinessId}>
						{launchBlockedBy}
					</p>
				) : null}
			</div>
		</>
	);

	if (layout === 'dialog') {
		return (
			<>
				<DialogBody className="@container grid gap-4 px-5 py-5">{fields}</DialogBody>
				<DialogFooter className="flex-col gap-3 border-t border-border p-5 sm:flex-row sm:items-start sm:justify-between">
					{actions}
				</DialogFooter>
			</>
		);
	}

	return (
		<div className={cn('grid gap-4', compact && 'max-w-lg')}>
			<div className="@container grid gap-4">{fields}</div>
			<div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-start sm:justify-between">
				{actions}
			</div>
		</div>
	);
}
