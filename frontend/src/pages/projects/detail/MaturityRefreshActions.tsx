import { default as RotateCcw } from 'lucide-react/dist/esm/icons/rotate-ccw';

import type { MaturityNextAction, MaturityStage } from '../../../api/types.ts';

import { Button } from '../../../components/ui/button.tsx';
import { microLabelClass } from '../../../lib/typography.ts';
import { actionStageLabel, nextActionLabel } from './maturityOverviewUtils.ts';

interface MaturityRefreshActionsProps {
	actions: readonly MaturityNextAction[];
	currentStageId: null | string;
	disabled: boolean;
	onRun: (action: MaturityNextAction) => void;
	stages: readonly MaturityStage[];
}

/**
 * Stale items to refresh, from every stage. A stale item still counts as covered, so this list
 * stays when every stage is complete; an action from a stage other than the current one names it.
 */
export function MaturityRefreshActions({
	actions,
	currentStageId,
	disabled,
	onRun,
	stages,
}: MaturityRefreshActionsProps) {
	if (actions.length === 0) return null;
	return (
		<section aria-label="Refresh stale items" className="mt-4 space-y-2">
			<div className={`text-muted-foreground ${microLabelClass}`}>Refresh stale items</div>
			<ul className="flex flex-wrap gap-2">
				{actions.map((action) => {
					const stageLabel = actionStageLabel(action, currentStageId, stages);
					return (
						<li key={`${action.stageId}:${action.slug}`}>
							<Button
								disabled={disabled}
								onClick={() => onRun(action)}
								size="compact"
								variant="secondary">
								<RotateCcw className="h-3.5 w-3.5" />
								{nextActionLabel(action)}
								{stageLabel ? (
									<span className="text-muted-foreground">({stageLabel})</span>
								) : null}
							</Button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
