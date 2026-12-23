import { default as ArrowRight } from 'lucide-react/dist/esm/icons/arrow-right';
import { default as Copy } from 'lucide-react/dist/esm/icons/copy';
import { default as Play } from 'lucide-react/dist/esm/icons/play';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import type { MaturityRunNextRequest } from '../../../api/maturity.ts';
import type { MaturityDetail, MaturityNextAction, ReleaseEvidence } from '../../../api/types.ts';
import type { LaunchTargetValue } from '../../../api/types/launchDefaults.ts';

import { DisclosureMarker } from '../../../components/shared/DisclosureMarker.tsx';
import { LaunchTargetControl } from '../../../components/shared/LaunchTargetControl.tsx';
import { MaturityRing } from '../../../components/shared/MaturityRing.tsx';
import { Badge } from '../../../components/ui/badge.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { Card, CardHeader } from '../../../components/ui/card.tsx';
import { useRunMaturityNext } from '../../../hooks/useProjects.ts';
import { liveSearchParams } from '../../../lib/liveSearchParams.ts';
import {
	isFullyMatured,
	maturityRingLabel,
	maturityStateLabel,
} from '../../../lib/maturityState.ts';
import { microLabelClass } from '../../../lib/typography.ts';
import { MaturityCoverageSummary } from './MaturityCoverageSummary.tsx';
import { defaultExpandedMaturityStageIds } from './maturityExpansion.ts';
import { nextActionIconKind, nextActionLabel, stageCountLabel } from './maturityOverviewUtils.ts';
import { MaturityRefreshActions } from './MaturityRefreshActions.tsx';
import { MaturityStageBlock } from './MaturityStageBlock.tsx';
import { reintakeCardLocation } from './projectDetailNavigation.ts';
import { useMaturityWaiverFlow } from './useMaturityWaiverFlow.tsx';

// Re-run intake opens the Management card and launches nothing, so it gets an arrow, not play.
const NEXT_ACTION_ICON: Record<ReturnType<typeof nextActionIconKind>, typeof Play> = {
	copy: Copy,
	navigate: ArrowRight,
	play: Play,
};

export function MaturityOverview({
	maturity,
	projectId,
	projectPath,
	release,
}: {
	maturity: MaturityDetail;
	projectId: string;
	projectPath: string;
	/** What the local tags point at, for the Release evidence stage. */
	release: { deploymentExpected: boolean; evidence: ReleaseEvidence };
}) {
	const navigate = useNavigate();
	const waiverFlow = useMaturityWaiverFlow(projectId);
	const runMutation = useRunMaturityNext(projectId);
	// One launch target for every maturity action launched from this card.
	const [launchTarget, setLaunchTarget] = useState<LaunchTargetValue>({});
	const [expandedStageIds, setExpandedStageIds] = useState<ReadonlySet<string>>(() =>
		defaultExpandedMaturityStageIds(maturity.stages),
	);

	function launchOverrides(): Partial<
		Pick<MaturityRunNextRequest, 'backend' | 'model' | 'reasoningEffort'>
	> {
		return {
			...(launchTarget.backend ? { backend: launchTarget.backend } : {}),
			...(launchTarget.model ? { model: launchTarget.model } : {}),
			...(launchTarget.reasoningEffort
				? { reasoningEffort: launchTarget.reasoningEffort }
				: {}),
		};
	}
	const disabled = waiverFlow.isPending || runMutation.isPending;

	function toggleStage(stageId: string): void {
		setExpandedStageIds((current) => {
			const next = new Set(current);
			if (next.has(stageId)) {
				next.delete(stageId);
			} else {
				next.add(stageId);
			}
			return next;
		});
	}

	function runAudit(auditName: string): void {
		runMutation.mutate(
			{ auditName, slug: `audit:${auditName}`, ...launchOverrides() },
			{
				onError(error) {
					toast.error(error instanceof Error ? error.message : 'Audit launch failed');
				},
				onSuccess(result) {
					if (result.runId) {
						toast.success(`Audit ${auditName} launched (run ${result.runId})`);
					} else {
						toast.success(`Audit ${auditName} dispatched`);
					}
				},
			},
		);
	}

	function runNextAction(action: MaturityNextAction): void {
		if (action.invocation === 'feature') {
			void navigate(reintakeCardLocation(liveSearchParams()));
			return;
		}
		if (action.invocation === 'manual') {
			if (action.target) {
				void navigator.clipboard
					.writeText(action.target)
					.then(() => toast.success(`Copied: ${action.target}`))
					.catch(() => toast.error('Clipboard write failed'));
			} else if (action.hint) {
				toast.message(action.hint);
			}
			return;
		}
		const body: MaturityRunNextRequest = { slug: action.slug, ...launchOverrides() };
		if (action.auditName) body.auditName = action.auditName;
		runMutation.mutate(body, {
			onError(error) {
				toast.error(error instanceof Error ? error.message : 'Run failed');
			},
			onSuccess(result) {
				if (result.runId) {
					toast.success(`Launched ${action.slug} (run ${result.runId})`);
				} else if (result.sessionId) {
					toast.success(`Launched ${action.slug} (session ${result.sessionId})`);
				} else if (result.hint) {
					toast.message(result.hint);
				} else {
					toast.success(`Dispatched ${action.slug}`);
				}
			},
		});
	}

	// The state decides, never the percent: an uncomputed score is neither complete nor a reading.
	const isComplete = maturity.state === 'complete';
	const unavailable = maturity.state === 'unavailable';
	// "Fully matured" claims more than a settled checklist; isFullyMatured says what.
	const fullyMatured = isFullyMatured(maturity);
	const nextAction = maturity.nextAction;
	const nextActionStage = maturity.stages.find((stage) => stage.id === nextAction?.stageId);
	const NextActionIcon = NEXT_ACTION_ICON[nextAction ? nextActionIconKind(nextAction) : 'play'];
	return (
		<Card>
			{/* The header is the card's first flow child at every width, not the first child of the
			    right-hand column. Below `xl` the two columns stack and the ring went first: at
			    1024x768 the card opened at y=433 with an unlabelled 210px graphic and its own
			    "Project maturity" heading did not appear until y=678, 245px inside the card. Only
			    the body reflows now, so the card is titled at the top in both layouts. */}
			<CardHeader
				action={
					<LaunchTargetControl
						onChange={setLaunchTarget}
						projectDir={projectPath}
						value={launchTarget}
					/>
				}
				className="mb-3"
				headingLevel={3}
				status={
					isComplete ? (
						<Badge tone={fullyMatured ? 'emerald' : 'neutral'}>
							{fullyMatured ? 'Fully matured' : 'Checklist complete'}
						</Badge>
					) : undefined
				}
				title="Project maturity"
			/>
			<div className="flex flex-wrap items-start gap-4 xl:flex-nowrap">
				<div className="flex shrink-0 flex-col items-center gap-3 max-xl:w-full xl:sticky xl:top-4">
					{/* A complete project's phone layout drops the ring and the stage list for the
					    compact stage summary, but keeps the counts: they are what says a complete
					    checklist's evidence is stale or deferred. */}
					<div
						className={`flex flex-col items-center gap-3 ${isComplete ? 'max-sm:hidden' : ''}`}>
						<MaturityRing
							ariaLabel={maturityRingLabel('Project', maturity)}
							centerCaption="Coverage"
							maturity={maturity}
							showCenterLabel={!unavailable}
							size={144}
						/>
						<div className="text-center">
							<div className="text-sm font-semibold text-foreground">
								{maturityStateLabel(maturity)}
							</div>
							{maturity.nextArtifactLabel ? (
								<div className="text-xs text-muted-foreground">
									Next: {maturity.nextArtifactLabel}
								</div>
							) : null}
						</div>
					</div>
					<MaturityCoverageSummary maturity={maturity} />
					{maturity.state === 'gap' && maturity.nextAction ? (
						<div className="flex flex-col items-center gap-1">
							<div className={`text-muted-foreground ${microLabelClass}`}>
								Next overall step
							</div>
							<Button
								disabled={disabled}
								onClick={() =>
									maturity.nextAction && runNextAction(maturity.nextAction)
								}
								variant="primary">
								<NextActionIcon className="h-4 w-4" />
								{nextActionLabel(maturity.nextAction)}
							</Button>
						</div>
					) : null}
				</div>
				{isComplete ? (
					<details className="group w-full rounded-md border border-border sm:hidden">
						<summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-medium text-foreground marker:content-none">
							<span className="flex items-center gap-2">
								<DisclosureMarker />
								{maturity.stages.length} maturity stages complete
							</span>
							<span className="text-xs text-muted-foreground">Review</span>
						</summary>
						<ul className="divide-y divide-border border-t border-border px-3">
							{maturity.stages.map((stage) => (
								<li
									className="flex justify-between gap-3 py-2 text-xs"
									key={stage.id}>
									<span className="text-foreground">{stage.label}</span>
									<span className="font-mono text-muted-foreground tabular-nums">
										{stageCountLabel(stage)}
									</span>
								</li>
							))}
						</ul>
					</details>
				) : null}
				<div
					className={`min-w-0 space-y-2 max-xl:w-full xl:flex-1 ${isComplete ? 'max-sm:hidden' : ''}`}>
					{maturity.stages.map((stage) => {
						return (
							<MaturityStageBlock
								auditCoverage={maturity.auditCoverage}
								auditProfileLabel={maturity.auditProfileLabel}
								disabled={disabled}
								expanded={expandedStageIds.has(stage.id)}
								isAuditStage={stage.id === 'audited'}
								key={stage.id}
								nextActionStage={nextActionStage}
								onRunAudit={runAudit}
								onToggle={() => toggleStage(stage.id)}
								onToggleSkip={waiverFlow.onToggleSkip}
								release={release}
								stage={stage}
							/>
						);
					})}
				</div>
			</div>
			<MaturityRefreshActions
				actions={maturity.refreshActions}
				currentStageId={maturity.currentStageId}
				disabled={disabled}
				onRun={runNextAction}
				stages={maturity.stages}
			/>
			{waiverFlow.dialog}
		</Card>
	);
}
