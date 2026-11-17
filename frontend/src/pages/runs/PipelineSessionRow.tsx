import { default as CircleStop } from 'lucide-react/dist/esm/icons/circle-stop';
import { default as FileText } from 'lucide-react/dist/esm/icons/file-text';
import { default as Workflow } from 'lucide-react/dist/esm/icons/workflow';
import { Link } from 'react-router';

import type { PipelineSessionRecord } from '../../api/types.ts';

import { DisclosureMarker } from '../../components/shared/DisclosureMarker.tsx';
import { ParkedWorkBadge } from '../../components/shared/ParkedWorkBadge.tsx';
import { Badge } from '../../components/ui/badge.tsx';
import { Button, buttonClassName, IconButton } from '../../components/ui/button.tsx';
import { cn } from '../../lib/cn.ts';
import { traceDataMovement } from '../../lib/dataMovementTrace.ts';
import { formatActiveDuration, formatDate } from '../../lib/formatters.ts';
import { pipelineProgressLabel } from '../../lib/pipelineProgress.ts';
import {
	isSessionActive,
	sessionDisplayStatus,
	sessionStatusLabel,
	sessionStatusTone,
	sessionStopUnavailableReason,
} from '../../lib/pipelineSessionStatus.ts';
import {
	containerHoverClass,
	containerSelectableClass,
	containerSelectedClass,
	containerSelectionHandler,
	leadingSlotClass,
	wideOnlyColumnClass,
} from '../../lib/runRowUtils.ts';
import { ConsoleSelectionButton, NarrowRowMeta, ProjectDetailLink } from './ExecutionRowLinks.tsx';
import { FailureReason } from './FailureReason.tsx';
import { PipelineSessionIdentityBadges } from './PipelineSessionIdentityBadges.tsx';
import { isMultiStepSession, isSkillSession } from './unifiedEntries.ts';

interface PipelineSessionRowProps {
	expanded: boolean;
	now: number;
	onSelect: (id: string) => void;
	onStop: (id: string, force: boolean) => void;
	onToggle: (id: string) => void;
	projectRouteId: string | undefined;
	selected: boolean;
	session: PipelineSessionRecord;
	/** See UnifiedExecutionTableProps: `false` drops the never-enabled Stop from History rows. */
	showLifecycleControls: boolean;
}

function SessionActions({
	onStop,
	session,
	showLifecycleControls,
}: Pick<PipelineSessionRowProps, 'onStop' | 'session' | 'showLifecycleControls'>) {
	const sessionContext = `${session.recipeName} (${session.projectName})`;
	const stopBlockedReason = sessionStopUnavailableReason(session.status);
	// The first Stop lets the run reach its iteration boundary; while it does, the same control is
	// the explicit force stop that kills the run tree.
	const stopping = session.status === 'stopping';
	const stopActionLabel = stopping ? 'Force stop session (kills the run now)' : 'Stop session';
	return (
		// Two 32px controls plus an 8px gap fit the ACTIONS cell at every width the table renders at;
		// left wrappable they stacked at 768 and every session row grew to double the height of the
		// single-control run rows beside it.
		<div className="flex flex-nowrap gap-2">
			<Link
				aria-label={`View report for ${sessionContext}`}
				// An unscoped `h-8 w-8` override would strip the `icon` size's `h-11 w-11` and leave
				// 32x32 on a phone — the smallest control in the app that is a real navigation
				// action. The override is `sm:` scoped, so the ACTIONS cell keeps its 32px pair at
				// the widths the reasoning below is about, and the floor applies where there is no cell.
				className={cn(buttonClassName('secondary', 'sm:h-8 sm:w-8', 'icon'), 'shrink-0')}
				onClick={() =>
					traceDataMovement({
						category: 'event',
						layer: 'ui',
						operation: 'pipeline.report.navigate',
						source: 'RunsPage',
						summary: { sessionId: session.id },
					})
				}
				title="Report"
				to={`/pipeline-sessions/${session.id}`}>
				<FileText aria-hidden="true" className="h-3.5 w-3.5" />
			</Link>
			{showLifecycleControls ? (
				<IconButton
					ariaLabel={
						stopBlockedReason !== null
							? `${stopBlockedReason} for ${sessionContext}`
							: `${stopActionLabel}: ${sessionContext}`
					}
					className="shrink-0 sm:h-8 sm:w-8"
					disabled={!isSessionActive(session.status)}
					onClick={() => onStop(session.id, stopping)}
					title={stopBlockedReason ?? stopActionLabel}
					variant="danger">
					<CircleStop aria-hidden="true" className="h-3.5 w-3.5" />
				</IconButton>
			) : null}
		</div>
	);
}

function SessionTitle({
	expanded,
	onSelect,
	onToggle,
	selected,
	session,
}: Pick<PipelineSessionRowProps, 'expanded' | 'onSelect' | 'onToggle' | 'selected' | 'session'>) {
	// Single-step pipelines don't nest: no chevron, no step chip — the row stands alone.
	const multiStep = isMultiStepSession(session);
	return (
		<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
			{/* The leading slot and the name are one group that cannot wrap internally: as separate
			    wrappable items the teal icon was left orphaned on its own line with a long recipe
			    name dropping beneath it. The slot is a fixed 24px on every row type — chevron for a
			    multi-step session, Workflow icon otherwise, empty on run rows — so the whole NAME
			    column shares one left edge instead of zig-zagging by row type. */}
			<div className="flex min-w-0 items-center gap-2">
				<span className={leadingSlotClass}>
					{multiStep ? (
						<Button
							aria-expanded={expanded}
							aria-label={`${expanded ? 'Collapse' : 'Expand'} steps for ${session.recipeName}`}
							className="px-1"
							onClick={() => onToggle(session.id)}
							size="compact"
							variant="ghost">
							<DisclosureMarker open={expanded} />
						</Button>
					) : (
						<Workflow aria-hidden="true" className="h-4 w-4 text-accent" />
					)}
				</span>
				<ConsoleSelectionButton
					className="truncate"
					label={`Show ${session.recipeName} pipeline in Live Console`}
					onSelect={() => selectSession(onSelect, session)}
					selected={selected}>
					<span title={session.recipeName}>{session.recipeName}</span>
				</ConsoleSelectionButton>
			</div>
			{multiStep && (
				<span className="font-mono text-xs text-muted-foreground">
					{pipelineProgressLabel(session)}
				</span>
			)}
		</div>
	);
}

function selectSession(onSelect: (id: string) => void, session: PipelineSessionRecord): void {
	traceDataMovement({
		category: 'event',
		layer: 'ui',
		operation: 'runs.console.select',
		source: 'RunsPage',
		summary: { sessionId: session.id },
	});
	onSelect(session.id);
}

function SessionProjectLink({
	className,
	projectRouteId,
	session,
}: { className?: string } & Pick<PipelineSessionRowProps, 'projectRouteId' | 'session'>) {
	if (projectRouteId === undefined) {
		return <span className="text-muted-foreground">{session.projectName}</span>;
	}
	return (
		<ProjectDetailLink
			className={className}
			href={`/projects/${encodeURIComponent(projectRouteId)}`}
			label={`Open ${session.projectName} project details`}
			name={session.projectName}
		/>
	);
}

function SessionMeta({
	projectRouteId,
	session,
}: Pick<PipelineSessionRowProps, 'projectRouteId' | 'session'>) {
	return (
		<div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
			<Badge tone="neutral">{isSkillSession(session) ? 'Skill' : 'Pipeline'}</Badge>
			<PipelineSessionIdentityBadges identities={session.executionIdentities} />
			<SessionProjectLink projectRouteId={projectRouteId} session={session} />
			<span className="tabular-nums">{formatDate(session.startedAt)}</span>
		</div>
	);
}

// When the stop was asked for, under the 'Stopping' badge, in the same muted line as the start time.
function StopRequestedAt({ session }: Pick<PipelineSessionRowProps, 'session'>) {
	if (session.status !== 'stopping' || session.stopRequestedAt === null) return null;
	return (
		<div className="mt-1 text-xs text-muted-foreground tabular-nums">
			Stop requested {formatDate(session.stopRequestedAt)}
		</div>
	);
}

export function PipelineSessionRow(props: PipelineSessionRowProps) {
	const { now, onSelect, selected, session } = props;
	return (
		<tr
			aria-selected={selected}
			className={cn(
				'border-b transition-colors last:border-0',
				containerSelectableClass,
				selected ? containerSelectedClass : containerHoverClass,
			)}
			onClick={containerSelectionHandler(() => selectSession(onSelect, session))}>
			<td className="max-w-0 py-3 pr-3 pl-4">
				<SessionTitle {...props} />
				<div className="mt-1 truncate text-xs text-muted-foreground tabular-nums">
					<NarrowRowMeta
						parts={[isSkillSession(session) ? 'Skill' : 'Pipeline']}
						project={<SessionProjectLink {...props} className="inline" />}
					/>
					{formatDate(session.startedAt)}
				</div>
			</td>
			<td className={cn('px-3 py-3', wideOnlyColumnClass)}>
				<SessionProjectLink {...props} />
			</td>
			<td className={cn('px-3 py-3', wideOnlyColumnClass)}>
				<Badge tone="neutral">{isSkillSession(session) ? 'Skill' : 'Pipeline'}</Badge>
			</td>
			{/* The desktop MODEL cell has a fixed budget and a session can carry more than one
			    runtime, so this is the cell that produced `co…  gpt-5…  hi…`. The wrapping meta
			    line on the mobile card has no such budget and keeps the full labels. */}
			<td className="px-3 py-3">
				<PipelineSessionIdentityBadges
					compactReasoningLabel
					identities={session.executionIdentities}
					variant="compact"
				/>
			</td>
			<td className="px-3 py-3">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge tone={sessionStatusTone(sessionDisplayStatus(session))}>
						{sessionStatusLabel(sessionDisplayStatus(session))}
					</Badge>
					<ParkedWorkBadge parkedWorkRuns={session.parkedWorkRuns} />
				</div>
				{session.errorMessage && <FailureReason message={session.errorMessage} />}
				<StopRequestedAt session={session} />
			</td>
			<td className="px-3 py-3 whitespace-nowrap tabular-nums">
				{formatActiveDuration(session.durationMs, session.startedAt, now)}
			</td>
			<td className="py-3 pr-4 pl-3">
				<SessionActions
					onStop={props.onStop}
					session={session}
					showLifecycleControls={props.showLifecycleControls}
				/>
			</td>
		</tr>
	);
}

export function PipelineSessionMobileCard(props: PipelineSessionRowProps) {
	const { now, onSelect, selected, session } = props;
	return (
		<div
			className={cn(
				'px-4 py-3 transition-colors',
				containerSelectableClass,
				selected ? containerSelectedClass : containerHoverClass,
			)}
			onClick={containerSelectionHandler(() => selectSession(onSelect, session))}>
			<SessionTitle {...props} />
			<SessionMeta projectRouteId={props.projectRouteId} session={session} />
			<div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<Badge tone={sessionStatusTone(sessionDisplayStatus(session))}>
					{sessionStatusLabel(sessionDisplayStatus(session))}
				</Badge>
				<ParkedWorkBadge parkedWorkRuns={session.parkedWorkRuns} />
				<span className="tabular-nums">
					{formatActiveDuration(session.durationMs, session.startedAt, now)}
				</span>
			</div>
			{session.errorMessage && <FailureReason message={session.errorMessage} />}
			<StopRequestedAt session={session} />
			<div className="mt-2">
				<SessionActions
					onStop={props.onStop}
					session={session}
					showLifecycleControls={props.showLifecycleControls}
				/>
			</div>
		</div>
	);
}
