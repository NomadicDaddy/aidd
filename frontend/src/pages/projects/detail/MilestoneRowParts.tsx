// The milestone row's state badge and progress bar, shared by the table and its phone card stack.

import type { ProjectMilestone } from '../../../api/types.ts';

import { Badge } from '../../../components/ui/badge.tsx';
import { milestoneStatePresentation } from '../projects-list-visuals.ts';
import { milestoneProgressLabel } from './milestonesUtils.ts';

export function MilestoneStateBadge({
	activeMilestone,
	milestone,
}: {
	activeMilestone: null | string;
	milestone: ProjectMilestone;
}) {
	const state = milestoneStatePresentation(milestone, activeMilestone);
	return (
		<Badge className="ml-1.5" showDot={state.label === 'current'} tone={state.tone}>
			{state.label}
		</Badge>
	);
}

export function MilestoneProgress({ milestone }: { milestone: ProjectMilestone }) {
	const { completed, deferred, total } = milestone;
	const percent = total === 0 ? 0 : Math.round((completed / total) * 100);
	return (
		<div className="min-w-[6rem] space-y-1">
			<span className="block font-mono text-xs whitespace-nowrap text-muted-foreground">
				{milestoneProgressLabel(completed, total, deferred)}
			</span>
			<div
				aria-label={`${percent}% passing`}
				aria-valuemax={100}
				aria-valuemin={0}
				aria-valuenow={percent}
				// The track is the perceptible hairline token, as on the Interview tab's bar:
				// `bg-muted` on the card is near-invisible, so a 0% milestone read as a row with no
				// bar at all beside its neighbours' teal slivers.
				className="h-1.5 overflow-hidden rounded-full bg-control-border"
				role="progressbar">
				<div className="h-full bg-accent" style={{ width: `${percent}%` }} />
			</div>
		</div>
	);
}
