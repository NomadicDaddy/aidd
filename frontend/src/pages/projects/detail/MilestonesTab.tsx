import { default as Plus } from 'lucide-react/dist/esm/icons/plus';
import { default as Wand2 } from 'lucide-react/dist/esm/icons/wand-2';
import { useState } from 'react';
import { toast } from 'sonner';

import type {
	ProjectMilestone,
	ProjectMilestoneMergePlan,
	ProjectMilestonePlan,
} from '../../../api/types.ts';

import { ApiError } from '../../../api/client.ts';
import { EmptyState } from '../../../components/shared/EmptyState.tsx';
import { ErrorState } from '../../../components/shared/ErrorState.tsx';
import { LoadingState } from '../../../components/shared/LoadingState.tsx';
import { TabIntro } from '../../../components/shared/TabIntro.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { Card, CardHeader } from '../../../components/ui/card.tsx';
import { Tooltip } from '../../../components/ui/tooltip.tsx';
import {
	useCreateProjectMilestone,
	useDeleteProjectMilestone,
	useMergeProjectMilestones,
	useProjectMilestones,
	useReassignProjectMilestones,
	useUpdateProjectMilestone,
} from '../../../hooks/useProjectMilestones.ts';
import { tableColumnClass } from '../../../lib/tableStyles.ts';
import { toneText } from '../../../lib/tones.ts';
import { MilestoneFormDialog, type MilestoneFormValues } from './MilestoneFormDialog.tsx';
import { MilestonePlanDialog } from './MilestonePlanDialog.tsx';
import { MilestoneMergeBar } from './MilestoneSelection.tsx';
import { useMilestoneSelection } from './milestoneSelectionState.ts';
import { MilestonesGateCallout } from './MilestonesGateCallout.tsx';
import { MilestonesTable } from './MilestonesTable.tsx';
import {
	milestonePlanNeedsReview,
	type MilestoneRequest,
	milestoneRequestVerb,
} from './milestonesUtils.ts';

const AUTO_PLACE_HELP =
	'Repair placement: push features after their dependencies, and pull completed features back to the milestone matching the shippedVersion their release stamped';

function isRefusedMerge(request: MilestoneRequest, error: unknown): boolean {
	return request.kind === 'merge' && error instanceof ApiError && error.status === 409;
}

export function MilestonesTab({ projectId }: { projectId: string }) {
	const milestones = useProjectMilestones(projectId);
	const createMilestone = useCreateProjectMilestone(projectId);
	const updateMilestone = useUpdateProjectMilestone(projectId);
	const deleteMilestone = useDeleteProjectMilestone(projectId);
	const reassign = useReassignProjectMilestones(projectId);
	const merge = useMergeProjectMilestones(projectId);
	const names = milestones.data?.milestones.map((milestone) => milestone.name) ?? [];
	const selection = useMilestoneSelection(names);
	const [form, setForm] = useState<{ milestone: null | ProjectMilestone } | null>(null);
	const [pending, setPending] = useState<{
		plan: ProjectMilestoneMergePlan | ProjectMilestonePlan;
		request: MilestoneRequest;
	} | null>(null);

	const busy =
		createMilestone.isPending ||
		updateMilestone.isPending ||
		deleteMilestone.isPending ||
		merge.isPending ||
		reassign.isPending;
	const intro = (
		<TabIntro
			description={
				<>
					Coding runs walk these in order and admit only the first incomplete one. Every
					change is previewed against the dependency graph before it is written to{' '}
					<span className="font-mono text-xs">roadmap.json</span>.
				</>
			}
			title="Milestones"
		/>
	);

	// An apply of a merge carries its preview's planToken, so the server refuses it if the roadmap or
	// the plan changed in between.
	function run(
		request: MilestoneRequest,
		dryRun: boolean,
		planToken?: string,
	): Promise<ProjectMilestoneMergePlan | ProjectMilestonePlan> {
		switch (request.kind) {
			case 'create':
				return createMilestone.mutateAsync({ ...request.input, dryRun });
			case 'delete':
				// destructive-confirmation-allow: `run` is the shared apply path for every plan, so
				// the confirmation is not at this line. It is in `milestonePlanNeedsReview`, which
				// returns true unconditionally for `kind === 'delete'`: a delete is always previewed,
				// always routed to MilestonePlanDialog, and only reaches `run(request, false)` from
				// `confirm()`.
				return deleteMilestone.mutateAsync({
					input: { ...request.input, dryRun },
					name: request.name,
				});
			case 'merge':
				return merge.mutateAsync({
					...request.input,
					dryRun,
					...(planToken === undefined ? {} : { expectPlanToken: planToken }),
				});
			case 'reassign':
				return reassign.mutateAsync({ dryRun });
			case 'update':
				return updateMilestone.mutateAsync({
					input: { ...request.input, dryRun },
					name: request.name,
				});
		}
	}

	// Everything is previewed first. Trivial plans apply straight through so a reorder click stays a
	// click; anything that moves features, warns, or leaves a violation stops for confirmation.
	async function start(request: MilestoneRequest): Promise<void> {
		try {
			const plan = await run(request, true);
			if (milestonePlanNeedsReview(plan, request)) {
				setPending({ plan, request });
				return;
			}
			await run(request, false);
			setForm(null);
			toast.success(`Milestone ${milestoneRequestVerb(request)}`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Milestone change failed');
		}
	}

	async function confirm(): Promise<void> {
		if (!pending) return;
		const token = 'planToken' in pending.plan ? pending.plan.planToken : undefined;
		try {
			await run(pending.request, false, token);
			toast.success(`Milestone ${milestoneRequestVerb(pending.request)}`);
			setPending(null);
			setForm(null);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Milestone change failed');
			// A refused merge (a stale preview, a run in flight, a held checkout) reopens on a fresh
			// preview rather than leaving the old one to be applied again; the toast says why.
			if (isRefusedMerge(pending.request, error)) {
				setPending(null);
				void start(pending.request);
			}
		}
	}

	function submitForm(values: MilestoneFormValues): void {
		const editing = form?.milestone ?? null;
		if (editing) {
			const input: { description?: string; name?: string; position?: number } = {
				description: values.description,
			};
			if (values.name !== editing.name) input.name = values.name;
			input.position = values.position;
			void start({ input, kind: 'update', name: editing.name });
			return;
		}
		void start({
			input: {
				description: values.description,
				name: values.name,
				position: values.position,
			},
			kind: 'create',
		});
	}

	if (milestones.isLoading) {
		return (
			<div className="space-y-4">
				{intro}
				<LoadingState message="Loading milestones…" />
			</div>
		);
	}
	if (milestones.isError || !milestones.data) {
		return (
			<div className="space-y-4">
				{intro}
				<ErrorState
					error={milestones.error}
					onRetry={() => void milestones.refetch()}
					title="Could not load milestones"
				/>
			</div>
		);
	}

	const view = milestones.data;
	return (
		<div className="space-y-4">
			{intro}
			<MilestonesGateCallout view={view} />
			<Card className={`overflow-hidden p-0 ${tableColumnClass}`}>
				<CardHeader
					action={
						<div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
							{/* The button's own Tooltip carries the help (on focus and hover), as on other
							    action buttons; a separate 16px help glyph had no chrome or desktop target. */}
							<Tooltip content={AUTO_PLACE_HELP} maxWidth="sm">
								<Button
									className="w-full sm:w-auto"
									disabled={busy}
									onClick={() => void start({ kind: 'reassign' })}>
									<Wand2 className="h-4 w-4" />
									<span className="sm:hidden">Auto-place</span>
									<span className="max-sm:hidden">Auto-place features</span>
								</Button>
							</Tooltip>
							<Button
								className="flex-1 sm:flex-none"
								disabled={busy}
								onClick={() => setForm({ milestone: null })}
								variant="primary">
								<Plus className="h-4 w-4" />
								New milestone
							</Button>
						</div>
					}
					actionLayout="stacked"
					className="mb-0 border-b border-border p-4"
					headingLevel={3}
					title="Roadmap order"
				/>
				{view.lifecycle === 'locked' ? (
					<p className={`border-b border-border px-4 py-3 text-xs ${toneText.amber}`}>
						This roadmap is marked <span className="font-mono">locked</span>. Milestone
						edits still apply, but the project is not expected to take new work.
					</p>
				) : null}
				{view.milestones.length === 0 ? (
					<EmptyState className="m-4">
						This roadmap has no milestones. Add one to give the coding gate an ordering
						to walk.
					</EmptyState>
				) : (
					<>
						{view.milestones.length > 1 ? (
							<MilestoneMergeBar
								busy={busy}
								names={names}
								onMerge={(input) => void start({ input, kind: 'merge' })}
								selection={selection}
							/>
						) : null}
						<MilestonesTable
							activeMilestone={view.activeMilestone}
							busy={busy}
							milestones={view.milestones}
							onDelete={(milestone) =>
								void start({ input: {}, kind: 'delete', name: milestone.name })
							}
							onEdit={(milestone) => setForm({ milestone })}
							onMove={(milestone, position) =>
								void start({
									input: { position },
									kind: 'update',
									name: milestone.name,
								})
							}
							selection={selection}
						/>
					</>
				)}
			</Card>
			{form ? (
				<MilestoneFormDialog
					busy={busy}
					count={view.milestones.length}
					existingNames={names}
					key={form.milestone?.name ?? '__new__'}
					milestone={form.milestone}
					onClose={() => setForm(null)}
					onSubmit={submitForm}
					open
				/>
			) : null}
			<MilestonePlanDialog
				busy={busy}
				onClose={() => setPending(null)}
				onConfirm={() => void confirm()}
				plan={pending?.plan ?? null}
				request={pending?.request ?? null}
			/>
		</div>
	);
}
