import { default as ArrowLeft } from 'lucide-react/dist/esm/icons/arrow-left';
import { default as CircleStop } from 'lucide-react/dist/esm/icons/circle-stop';
import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { toast } from 'sonner';

import type { PipelineSessionLook, PipelineSessionReport } from '../../api/types.ts';

import { ApiError } from '../../api/client.ts';
import { ConfirmDialog } from '../../components/shared/ConfirmDialog.tsx';
import { ErrorState } from '../../components/shared/ErrorState.tsx';
import { LoadingState } from '../../components/shared/LoadingState.tsx';
import { PageHeader } from '../../components/shared/PageHeader.tsx';
import { PageRail } from '../../components/shared/PageRail.tsx';
import { Badge } from '../../components/ui/badge.tsx';
import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.ts';
import { useNow } from '../../hooks/useNow.ts';
import { usePipelineSessionReport, usePipelineSessions } from '../../hooks/usePipelineSessions.ts';
import { useSessionLook } from '../../hooks/useSessionLook.ts';
import { pageRailByContentType } from '../../lib/contentRails.ts';
import { formatDate } from '../../lib/formatters.ts';
import { lookState, NEEDS_ANSWER } from '../../lib/lookState.ts';
import { isSessionActive, sessionStopOutcomeMessage } from '../../lib/pipelineSessionStatus.ts';
import { touchTargetTextClass } from '../../lib/touchTarget.ts';
import { SessionBody } from './SessionBody.tsx';

const PAGE_RAIL = pageRailByContentType.reading;

export function PipelineSessionReportPage() {
	const { id } = useParams();
	const reportQuery = usePipelineSessionReport(id);
	const pipelineSessions = usePipelineSessions();
	const report = reportQuery.data;
	const [showStopConfirm, setShowStopConfirm] = useState(false);
	const stopPending = pipelineSessions.stopSession.isPending;
	const sessionStatus = report?.session.status;
	const canStop = sessionStatus !== undefined && isSessionActive(sessionStatus);
	const lookQuery = useSessionLook(id, sessionStatus !== undefined && !canStop);
	const look = lookQuery.data ?? null;
	// While stopping, the second Stop is the explicit force stop that kills the run tree.
	const force = sessionStatus === 'stopping';
	const now = useNow(canStop);

	const handleConfirmStop = () => {
		if (!id) return;
		pipelineSessions.stopSession.mutate(
			{ force, id },
			{
				onError: (error) => {
					const message =
						error instanceof Error && error.message !== ''
							? error.message
							: 'Could not stop session';
					toast.error(message);
					setShowStopConfirm(false);
				},
				onSuccess: (status) => {
					toast.success(sessionStopOutcomeMessage(status));
					setShowStopConfirm(false);
				},
			},
		);
	};
	useDocumentTitle(
		report ? `${report.session.recipeName} · Pipeline Sessions` : 'Pipeline Session',
	);
	const notFound = reportQuery.error instanceof ApiError && reportQuery.error.status === 404;
	const hasOtherError = reportQuery.error !== null && !notFound;

	if (!id) return null;

	// All rounds of one piece of work stand at the newest one's address.
	const newer = look?.continuedBy ?? report?.asked?.answeredBy;
	if (newer) return <Navigate replace to={`/pipeline-sessions/${newer}`} />;

	const backLink = (
		<Link
			className={`inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground ${touchTargetTextClass}`}
			to="/runs">
			<ArrowLeft className="h-4 w-4" />
			Runs
		</Link>
	);

	if (notFound) {
		return (
			<div className="page-reveal space-y-5">
				{backLink}
				<Card>
					<h1 className="text-xl font-semibold text-foreground">
						Pipeline session not found
					</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						No pipeline session matches this URL. The session may have been removed or
						the link may be incorrect.
					</p>
					<div className="mt-4">
						<Link className={buttonClassName()} to="/runs">
							Back to Runs
						</Link>
					</div>
				</Card>
			</div>
		);
	}

	return (
		<PageRail className="page-reveal space-y-5" rail={PAGE_RAIL}>
			<PageHeader
				actions={
					report !== undefined && canStop ? (
						<Button
							disabled={stopPending}
							onClick={() => setShowStopConfirm(true)}
							variant="danger">
							<CircleStop className="h-4 w-4" />
							{force ? 'Force stop' : 'Stop'}
						</Button>
					) : undefined
				}
				breadcrumb={{ label: 'Runs', to: '/runs' }}
				// The session id is the value an operator pastes into a CLI or a log search, and it
				// lived only in the URL; the description slot every other page fills also keeps this
				// header from sitting empty beside the title.
				description={
					report ? (
						<>
							Pipeline session{' '}
							<span className="font-mono text-xs">{report.session.id}</span>
							<span className="whitespace-nowrap">
								{' '}
								· {report.session.projectName}
							</span>
							<StateLine look={look} report={report} />
						</>
					) : undefined
				}
				helpSlug="pipelines"
				title={
					taskTitle(look, report) ??
					report?.session.recipeName ??
					(reportQuery.isLoading ? 'Loading…' : 'Pipeline session')
				}
			/>

			{!report && reportQuery.isLoading && (
				<LoadingState message="Loading pipeline session…" />
			)}

			{!report && hasOtherError && (
				<>
					{backLink}
					<ErrorState
						error={reportQuery.error}
						message="Could not load pipeline session."
						onRetry={() => {
							void reportQuery.refetch();
						}}
					/>
				</>
			)}

			{report && <SessionBody lookQuery={lookQuery} now={now} report={report} />}

			<ConfirmDialog
				confirmLabel={force ? 'Force stop session' : 'Stop session'}
				description={
					force
						? 'The active run is killed now instead of at its iteration boundary. Work it has not committed may be lost.'
						: 'The active run finishes its current iteration and then stops; the session ends once it has. Shell steps stop at once.'
				}
				destructive
				isPending={stopPending}
				onClose={() => {
					if (!stopPending) setShowStopConfirm(false);
				}}
				onConfirm={handleConfirmStop}
				open={showStopConfirm}
				title={force ? 'Force stop pipeline session?' : 'Stop pipeline session?'}
			/>
		</PageRail>
	);
}

/** The task's own title, when the work or the question is about exactly one. */
function taskTitle(
	look: null | PipelineSessionLook,
	report: PipelineSessionReport | undefined,
): string | undefined {
	const titles = look?.records.map(({ title }) => title) ?? report?.asked?.tasks ?? [];
	return titles.length === 1 ? titles[0] : undefined;
}

function StateLine({
	look,
	report,
}: {
	look: null | PipelineSessionLook;
	report: PipelineSessionReport;
}) {
	if (look === null && !report.asked?.question) return null;
	const { label, tone } =
		look === null ? NEEDS_ANSWER : lookState(look, report.session, report.round);
	const { completedAt } = report.session;
	return (
		<span className="mt-2 flex flex-wrap items-center gap-2">
			<Badge tone={tone}>{label}</Badge>
			{completedAt === null ? null : <span>Finished {formatDate(completedAt)}</span>}
		</span>
	);
}
