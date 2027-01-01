import type { ReactNode } from 'react';

import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import type { PipelineSessionReport } from '../../api/types.ts';
import type { useSessionLook } from '../../hooks/useSessionLook.ts';
import type { Sending } from './look/BarParts.tsx';
import type { Landing } from './look/LandBar.tsx';

import { ErrorState } from '../../components/shared/ErrorState.tsx';
import { LoadingState } from '../../components/shared/LoadingState.tsx';
import { useLandSession } from '../../hooks/useLandSession.ts';
import { useSendBack } from '../../hooks/useSendBack.ts';
import { dropAnswers, versionKey } from '../../lib/lookAnswers.ts';
import { lookState } from '../../lib/lookState.ts';
import { isSessionActive } from '../../lib/pipelineSessionStatus.ts';
import { buildStepRows } from '../../lib/pipelineStepRows.ts';
import { sectionCaptionClass } from '../../lib/typography.ts';
import { OpenQuestion } from './look/OpenQuestion.tsx';
import { SessionLookView } from './look/SessionLookView.tsx';
import { WorkingNote } from './look/WorkingNote.tsx';
import { pipelineSessionStepSummary } from './pipelineSessionSummary.ts';
import { SessionSummaryCard } from './SessionSummaryCard.tsx';
import { ExecutedStepRow, PendingStepRow } from './StepRows.tsx';

// Kept above the view of one version, so that what a press came to is still said when it brings
// another version onto the page.
function useLanding({ id, projectName }: PipelineSessionReport['session']): Landing {
	const { data, isError, isPending, mutate } = useLandSession(id);
	return {
		failed: isError,
		land: (look, onSettled) =>
			mutate(
				{ id, look },
				{
					onSettled: () => onSettled?.(),
					onSuccess: ({ landed, taskOpen }) => {
						if (landed && !taskOpen)
							toast.success(`Landed. This work is part of ${projectName} now.`);
					},
				},
			),
		pending: isPending,
		result: data,
	};
}

// The answers go only once the new run has its session, and the page goes there with them.
function useSending({ id }: PipelineSessionReport['session']): Sending {
	const navigate = useNavigate();
	const { data, isError, isPending, mutate } = useSendBack(id);
	return {
		failed: isError,
		pending: isPending,
		result: data,
		send: (request) =>
			mutate(
				{ id, request },
				{
					onSuccess: ({ sessionId }) => {
						if (sessionId === null) return;
						dropAnswers(id, request.head);
						void navigate(`/pipeline-sessions/${sessionId}`, { replace: true });
					},
				},
			),
	};
}

interface SessionBodyProps {
	lookQuery: ReturnType<typeof useSessionLook>;
	now: number;
	report: PipelineSessionReport;
}

/**
 * What a person looks at in the session's work, or the plain report when it held none. When the look
 * can't be loaded, no command to land is named: a question or unsaved changes may stand against it.
 */
export function SessionBody({ lookQuery, now, report }: SessionBodyProps) {
	const { asked, round, session } = report;
	const landing = useLanding(session);
	const shared = {
		projectName: session.projectName,
		sending: useSending(session),
		sessionId: session.id,
	};
	const { data: look, isLoading } = lookQuery;
	if (isLoading) return <LoadingState message="Loading what there is to look at…" />;
	const details = (
		<>
			<SessionSummaryCard now={now} report={report} />
			<StepsCard now={now} report={report} />
		</>
	);
	if (look)
		return (
			<SessionLookView
				key={versionKey(session.id, look.head)}
				{...shared}
				landing={landing}
				look={look}
				round={round}
				state={lookState(look, session, round)}>
				{details}
			</SessionLookView>
		);
	if (asked?.question)
		return (
			<OpenQuestion key={session.id} {...shared} question={asked.question}>
				{details}
			</OpenQuestion>
		);
	return (
		<PlainReport lookQuery={lookQuery} report={report}>
			{details}
		</PlainReport>
	);
}

/** A session with nothing to look at or answer, or one that still works on what it was told. */
function PlainReport({
	children,
	lookQuery: { error, refetch },
	report: { round, session },
}: { children: ReactNode } & Pick<SessionBodyProps, 'lookQuery' | 'report'>) {
	return (
		<>
			{error === null ? null : (
				<ErrorState
					error={error}
					message="Could not load what there is to look at."
					onRetry={() => void refetch()}
				/>
			)}
			{round !== undefined && isSessionActive(session.status) ? (
				<WorkingNote round={round} />
			) : null}
			{children}
		</>
	);
}

function StepsCard({ now, report }: { now: number; report: PipelineSessionReport }) {
	const rows = buildStepRows(report);
	const singleStep = rows.length === 1;
	return (
		<section aria-labelledby="execution-heading" className="flex flex-col gap-3">
			{singleStep ? (
				<h2 className="sr-only" id="execution-heading">
					Execution
				</h2>
			) : (
				<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<h2 className={sectionCaptionClass} id="execution-heading">
						Steps
					</h2>
					<p className="text-sm text-muted-foreground">
						{pipelineSessionStepSummary(report.session)}
					</p>
				</div>
			)}
			<div>
				{rows.map((row) =>
					row.kind === 'executed' ? (
						<ExecutedStepRow
							attemptLabel={row.attemptLabel}
							badgeStatus={row.badgeStatus}
							failureReason={row.failureReason}
							key={`exec-${row.result.id}`}
							now={now}
							parentStepName={row.parentStepName}
							sessionErrorMessage={report.session.errorMessage}
							step={row.result}
							suppressName={
								singleStep && row.result.stepName === report.session.recipeName
							}
							suppressTiming={singleStep}
							totalSteps={report.session.totalSteps}
						/>
					) : (
						<PendingStepRow
							key={`pending-${row.sequenceNumber}`}
							sequenceNumber={row.sequenceNumber}
							step={row.step}
							totalSteps={report.session.totalSteps}
						/>
					),
				)}
			</div>
		</section>
	);
}
