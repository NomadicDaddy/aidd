import { default as Loader2 } from 'lucide-react/dist/esm/icons/loader-2';
import { default as Plus } from 'lucide-react/dist/esm/icons/plus';
import { default as Sparkles } from 'lucide-react/dist/esm/icons/sparkles';
import { useId } from 'react';

import type { LaunchTargetValue } from '../../api/types/launchDefaults.ts';

import { LaunchTargetControl } from '../../components/shared/LaunchTargetControl.tsx';
import { Button } from '../../components/ui/button.tsx';
import { fieldHintClass } from '../../lib/formStyles.ts';

function AdvisorButton({
	disabled,
	needsSpec,
	onClick,
	pending,
}: {
	disabled: boolean;
	needsSpec: boolean;
	onClick: () => void;
	pending: boolean;
}) {
	return (
		<Button
			disabled={disabled}
			onClick={onClick}
			title={needsSpec ? 'Add a spec so the advisor can recommend a mode.' : undefined}
			variant="secondary">
			{pending ? (
				<Loader2 className="h-4 w-4 animate-spin" />
			) : (
				<Sparkles className="h-4 w-4" />
			)}
			{pending ? 'Asking advisor…' : 'Choose for me'}
		</Button>
	);
}

// Footer of the create lane: launch-target control for the first run/intake (global
// defaults — the project directory does not exist yet) plus cancel/advisor/create.
export function ProjectCreateActions({
	advisorDisabled,
	advisorNeedsSpec,
	advisorPending,
	createDisabled,
	createLabel,
	createMissing,
	createPending,
	launchTarget,
	onAskAdvisor,
	onClose,
	onLaunchTargetChange,
	onSubmit,
	showAdvisor,
}: {
	advisorDisabled: boolean;
	advisorNeedsSpec: boolean;
	advisorPending: boolean;
	createDisabled: boolean;
	createLabel: string;
	/** What Create still needs (createBlockers); the line names them, so a disabled Create says why. */
	createMissing: string[];
	createPending: boolean;
	launchTarget: LaunchTargetValue;
	onAskAdvisor: () => void;
	onClose: () => void;
	onLaunchTargetChange: (value: LaunchTargetValue) => void;
	onSubmit: () => void;
	showAdvisor: boolean;
}) {
	const missingId = useId();
	const showMissing = createMissing.length > 0 && !createPending;
	return (
		<div className="grid gap-2">
			<div className="flex flex-wrap items-center justify-end gap-2">
				<div className="mr-auto">
					<LaunchTargetControl
						label="Launch"
						onChange={onLaunchTargetChange}
						size="default"
						value={launchTarget}
					/>
				</div>
				<Button onClick={onClose} variant="secondary">
					Cancel
				</Button>
				{showAdvisor ? (
					<AdvisorButton
						disabled={advisorDisabled}
						needsSpec={advisorNeedsSpec}
						onClick={onAskAdvisor}
						pending={advisorPending}
					/>
				) : null}
				<Button
					aria-describedby={showMissing ? missingId : undefined}
					disabled={createDisabled}
					onClick={onSubmit}
					variant="primary">
					{createPending ? (
						<Loader2 className="h-4 w-4 animate-spin" />
					) : (
						<Plus className="h-4 w-4" />
					)}
					{createLabel}
				</Button>
			</div>
			{/* Alone on its line at every width, so the end alignment is for the wide row only: on a
			    phone the buttons wrap and the line reads from the left (mobile-end-alignment). */}
			{showMissing ? (
				<p className={`${fieldHintClass} sm:text-right`} id={missingId}>
					{`Create needs ${createMissing.join(', ')}.`}
				</p>
			) : null}
		</div>
	);
}
