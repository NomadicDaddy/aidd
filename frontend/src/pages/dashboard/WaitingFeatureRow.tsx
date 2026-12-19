import { default as Check } from 'lucide-react/dist/esm/icons/check';
import { default as Undo } from 'lucide-react/dist/esm/icons/undo-2';
import { default as X } from 'lucide-react/dist/esm/icons/x';
import { type ReactNode } from 'react';

import type { FeatureStatusEntry } from '../../api/types.ts';

import { Badge } from '../../components/ui/badge.tsx';
import { Button } from '../../components/ui/button.tsx';
import {
	useApproveProjectFeature,
	useUpdateProjectFeatureStatus,
} from '../../hooks/useProjectFeatures.ts';
import { reportFailure } from '../../lib/failureToast.ts';
import { formatRelativeAge } from '../../lib/formatters.ts';
import { ROW_CLASS, RowHeader } from './WaitingApprovalRows.tsx';

/**
 * A parked feature row: one waiting on approval, blocked on a named condition, or awaiting a
 * named person's acceptance. Each offers only what the backend lets the panel do with it.
 */
export function WaitingFeatureRow({
	feature,
	projectId,
	projectName,
	showKind,
}: {
	feature: FeatureStatusEntry;
	projectId: string;
	projectName: string;
	showKind: boolean;
}) {
	const approveMutation = useApproveProjectFeature(projectId);
	const statusMutation = useUpdateProjectFeatureStatus(projectId);
	const pending = approveMutation.isPending || statusMutation.isPending;
	const title = feature.title ?? feature.id;

	function toBacklog(label: string): void {
		statusMutation.mutate(
			{ featureId: feature.id, status: 'backlog' },
			{ onError: reportFailure(label) },
		);
	}

	let action: ReactNode;
	// A record held for review waits on a branch, not on this queue: approving or dismissing it here
	// would erase the branch pin (the backend refuses both), so the row says where it waits instead.
	if (feature.heldBranch !== undefined) {
		action = <Badge tone="amber">Held for review on {feature.heldBranch}</Badge>;
	} else if (feature.status === 'awaiting_acceptance') {
		// Acceptance is recorded with `aidd records close --accepted-by`, never from the panel.
		action = <Badge tone="amber">Awaiting acceptance</Badge>;
	} else if (feature.status === 'blocked') {
		action = (
			<>
				<Badge tone="amber">Blocked</Badge>
				<Button
					aria-label={`Return feature to backlog: ${title}`}
					disabled={pending}
					onClick={() => toBacklog('Returning the feature to backlog')}
					size="compact"
					variant="ghost">
					<Undo className="h-3.5 w-3.5" />
					Return to backlog
				</Button>
			</>
		);
	} else {
		action = (
			<>
				<Button
					aria-label={`Approve feature: ${title}`}
					disabled={pending}
					onClick={() =>
						approveMutation.mutate(
							{ decisionRequired: false, featureId: feature.id },
							{ onError: reportFailure('Approving the feature') },
						)
					}
					size="compact"
					variant="secondary">
					<Check className="h-3.5 w-3.5" />
					Approve
				</Button>
				<Button
					aria-label={`Dismiss feature: ${title}`}
					disabled={pending}
					onClick={() => toBacklog('Dismissing the feature')}
					size="compact"
					variant="ghost">
					<X className="h-3.5 w-3.5" />
					Dismiss
				</Button>
			</>
		);
	}

	return (
		<li className={ROW_CLASS}>
			<RowHeader
				action={action}
				age={formatRelativeAge(feature.updatedAt)}
				kind="waiting_feature"
				project={projectName}
				showKind={showKind}
				title={title}
			/>
			{feature.waitsOn ? (
				<p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
					Waits on: {feature.waitsOn}
				</p>
			) : null}
		</li>
	);
}
