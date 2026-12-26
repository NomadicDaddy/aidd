import type { MaturityCoverage, MaturityStage, ReleaseEvidence } from '../../../api/types.ts';

import { DisclosureMarker } from '../../../components/shared/DisclosureMarker.tsx';
import { Badge } from '../../../components/ui/badge.tsx';
import { toneText } from '../../../lib/tones.ts';
import { MaturityArtifactRow } from './MaturityArtifactRow.tsx';
import { MaturityAuditRow } from './MaturityAuditRow.tsx';
import {
	coverageCountsLine,
	STAGE_ICON_BY_STATUS,
	stageCountLabel,
	stageHint,
	stageTone,
} from './maturityOverviewUtils.ts';
import { MaturityReleaseEvidence } from './MaturityReleaseEvidence.tsx';

interface MaturityStageBlockProps {
	/** The project's audit counts, shown split by freshness in the Audited stage's panel. */
	auditCoverage?: MaturityCoverage | undefined;
	auditProfileLabel: null | string;
	disabled: boolean;
	expanded: boolean;
	isAuditStage: boolean;
	/** The stage holding the overall next step, if there is one; it sets the hint under the rows. */
	nextActionStage: MaturityStage | undefined;
	onRunAudit: (auditName: string) => void;
	onToggle: () => void;
	onToggleSkip: (slug: string, skip: boolean) => void;
	/** Shown under the Release evidence stage's rows only. */
	release?: { deploymentExpected: boolean; evidence: ReleaseEvidence } | undefined;
	stage: MaturityStage;
}

export function MaturityStageBlock({
	auditCoverage,
	auditProfileLabel,
	disabled,
	expanded,
	isAuditStage,
	nextActionStage,
	onRunAudit,
	onToggle,
	onToggleSkip,
	release,
	stage,
}: MaturityStageBlockProps) {
	const Icon = STAGE_ICON_BY_STATUS[stage.status];
	const auditRows = isAuditStage
		? stage.artifacts.flatMap((artifact) =>
				artifact.audit ? [{ entry: artifact.audit, waiver: artifact.waiver }] : [],
			)
		: [];
	const applicableCount = stage.artifacts.filter(
		(artifact) => artifact.audit && artifact.status !== 'skipped',
	).length;
	const hint = stageHint(stage, nextActionStage);
	const panelId = `maturity-stage-panel-${stage.id}`;
	const headerId = `maturity-stage-header-${stage.id}`;
	return (
		<div className="rounded-md border border-border">
			<button
				aria-controls={panelId}
				aria-expanded={expanded}
				className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-muted/40 max-sm:min-h-11"
				id={headerId}
				onClick={onToggle}
				type="button">
				{/* The identity half does not shrink and the description does. With both `min-w-0`
				    and competing for the same row, at 768 it is the stage number and name that get
				    cut — every row reading "oduct inte…", "roject stru…" with the status icon
				    sitting over the first characters. */}
				<div className="flex min-w-0 flex-1 flex-col gap-0.5 lg:flex-row lg:items-center lg:gap-2">
					<div className="flex shrink-0 items-center gap-2">
						<span className="text-muted-foreground">
							<DisclosureMarker open={expanded} />
						</span>
						<Icon className={`h-4 w-4 shrink-0 ${toneText[stageTone(stage)]}`} />
						<span className="text-sm font-medium text-foreground">
							{stage.order}. {stage.label}
						</span>
					</div>
					{/* The parts are set apart by layout alone, so the button's name ran them
					    together: '…are captured.3/3complete'. The sr-only commas give a screen
					    reader the pauses the eye gets from the spacing. */}
					<span className="min-w-0 text-xs text-muted-foreground lg:truncate">
						<span className="sr-only">, </span>
						{stage.description}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<span className="font-mono text-xs text-muted-foreground">
						<span className="sr-only">, </span>
						{stageCountLabel(stage)}
						<span className="sr-only">, </span>
					</span>
					<Badge tone={stageTone(stage)}>{stage.status}</Badge>
				</div>
			</button>
			{expanded ? (
				<div
					aria-labelledby={headerId}
					className="space-y-1.5 border-t border-border px-3 py-2"
					id={panelId}
					role="region">
					{isAuditStage && auditProfileLabel ? (
						<div className="text-xs text-muted-foreground">
							Profile: {auditProfileLabel} — {applicableCount} audit
							{applicableCount === 1 ? '' : 's'} applicable
						</div>
					) : null}
					{/* The header's count joins fresh and stale as covered; the panel splits it. */}
					{isAuditStage && auditCoverage ? (
						<div className="text-xs text-muted-foreground tabular-nums">
							{coverageCountsLine(auditCoverage)}
						</div>
					) : null}
					{isAuditStage
						? auditRows.map(({ entry, waiver }) => (
								<MaturityAuditRow
									disabled={disabled}
									entry={entry}
									key={entry.auditName}
									onRun={onRunAudit}
									onToggleSkip={onToggleSkip}
									waiver={waiver}
								/>
							))
						: stage.artifacts.map((artifact) => (
								<MaturityArtifactRow
									artifact={artifact}
									disabled={disabled}
									key={artifact.slug}
									onToggleSkip={onToggleSkip}
								/>
							))}
					{stage.artifacts.length === 0 ? (
						<p className="text-xs text-muted-foreground">No artifacts in this stage.</p>
					) : null}
					{release && stage.id === 'shipped' ? (
						<MaturityReleaseEvidence
							deploymentExpected={release.deploymentExpected}
							evidence={release.evidence}
						/>
					) : null}
					{hint ? <p className="pt-1 text-xs text-muted-foreground">{hint}</p> : null}
				</div>
			) : null}
		</div>
	);
}
