import { WAITING_APPROVAL_INLINE_STATUS } from 'aidd-shared/metadata/features/statuses';
import { default as Check } from 'lucide-react/dist/esm/icons/check';
import { default as PauseCircle } from 'lucide-react/dist/esm/icons/circle-pause';
import { default as Undo } from 'lucide-react/dist/esm/icons/undo-2';
import { type ReactNode } from 'react';

import type { FeatureStatusEntry, PipelineSessionRecord } from '../../api/types.ts';

import { LookAtItLink } from '../../components/shared/LookAtItLink.tsx';
import { Badge } from '../../components/ui/badge.tsx';
import { Button } from '../../components/ui/button.tsx';
import {
	useApproveProjectFeature,
	useUpdateProjectFeatureStatus,
} from '../../hooks/useProjectFeatures.ts';
import { reportFailure } from '../../lib/failureToast.ts';
import { formatRelativeAge } from '../../lib/formatters.ts';
import { ROW_CLASS, RowHeader } from './WaitingApprovalRows.tsx';

function heldAction(branch: string, session: PipelineSessionRecord | undefined): ReactNode {
	if (session === undefined) return <Badge tone="amber">Held for review on {branch}</Badge>;
	return (
		<>
			<Badge tone="amber">Held for review</Badge>
			<LookAtItLink session={session} />
		</>
	);
}

/**
 * A parked feature row: one waiting on approval, blocked on a named condition, or awaiting a
 * named person's acceptance. Each offers only what the backend lets the panel do with it.
 */
export function WaitingFeatureRow({
	feature,
	heldBy,
	projectId,
	projectName,
	showKind,
}: {
	feature: FeatureStatusEntry;
	/** The session that holds the record's work, when a session made it. */
	heldBy: PipelineSessionRecord | undefined;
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

	// The one inline change the backend allows from waiting_approval: keep the record, stop asking.
	function defer(): void {
		statusMutation.mutate(
			{ featureId: feature.id, status: WAITING_APPROVAL_INLINE_STATUS },
			{ onError: reportFailure('Deferring the feature') },
		);
	}

	let action: ReactNode;
	// A record held for review waits on a branch, not on this queue: approving or dismissing it here
	// would erase the branch pin (the backend refuses both), so the row leads to it instead.
	if (feature.heldBranch !== undefined) {
		action = heldAction(feature.heldBranch, heldBy);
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
					aria-label={`Defer feature: ${title}`}
					disabled={pending}
					onClick={defer}
					size="compact"
					title="Defer: keep the record, stop asking for approval"
					variant="ghost">
					<PauseCircle className="h-3.5 w-3.5" />
					Defer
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
