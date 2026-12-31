import { default as ArrowRight } from 'lucide-react/dist/esm/icons/arrow-right';
import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';
import { default as Workflow } from 'lucide-react/dist/esm/icons/workflow';
import { Link } from 'react-router';

import type { PipelineSessionRecord } from '../../api/types.ts';

import { EmptyState } from '../../components/shared/EmptyState.tsx';
import { SkeletonLines } from '../../components/shared/LoadingState.tsx';
import { LookAtItLink } from '../../components/shared/LookAtItLink.tsx';
import { OverflowScroller } from '../../components/shared/OverflowScroller.tsx';
import { RelativeAge } from '../../components/shared/RelativeAge.tsx';
import { SessionOutcomeBadge } from '../../components/shared/SessionOutcomeBadge.tsx';
import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { Card, CardHeader, cardHeaderLinkClass } from '../../components/ui/card.tsx';
import { sessionExplanation, sessionTitle } from '../../lib/pipelineSessionOutcome.ts';
import { tableMeasureClass } from '../../lib/tableStyles.ts';
import { toneText } from '../../lib/tones.ts';
import { touchTargetTextClass } from '../../lib/touchTarget.ts';

const MAX_ITEMS = 5;

// Every session that waits for somebody, then the newest others while there is room. The waiting ones
// come in a list of their own, so none falls off the card however many sessions finished since.
function shownSessions(
	waiting: PipelineSessionRecord[],
	sessions: PipelineSessionRecord[],
): PipelineSessionRecord[] {
	const listed = new Set(waiting.map(({ id }) => id));
	const others = sessions.filter(({ id, outcome }) => outcome !== null && !listed.has(id));
	return [...waiting, ...others.slice(0, Math.max(0, MAX_ITEMS - waiting.length))];
}

function SessionRow({ session }: { session: PipelineSessionRecord }) {
	const explanation = sessionExplanation(session);
	return (
		<li className="py-2 pr-1 pl-1 max-sm:pr-4">
			<div className="flex flex-wrap items-baseline justify-between gap-x-2">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<SessionOutcomeBadge session={session} />
					<Link
						className={`truncate font-medium text-foreground hover:text-accent ${touchTargetTextClass}`}
						title={sessionTitle(session)}
						to={`/pipeline-sessions/${session.id}`}>
						{sessionTitle(session)}
					</Link>
					<span className="truncate text-muted-foreground">{session.projectName}</span>
				</div>
				<span className="shrink-0 text-xs text-muted-foreground">
					<RelativeAge compact value={session.completedAt ?? session.startedAt} />
				</span>
			</div>
			{explanation === null ? null : (
				<p
					className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground"
					title={explanation.text}>
					{explanation.text}
				</p>
			)}
			<LookAtItLink session={session} />
		</li>
	);
}

interface SessionsQuery {
	isError: boolean;
	isLoading: boolean;
	onRetry: () => void;
}

function NoSessions({ isError, isLoading, onRetry }: SessionsQuery) {
	if (isError)
		return (
			<EmptyState
				action={
					<Button className="text-xs" onClick={onRetry} variant="secondary">
						<RefreshCw className="h-3.5 w-3.5" />
						Retry
					</Button>
				}>
				Failed to load pipeline sessions.
			</EmptyState>
		);
	if (isLoading) return <SkeletonLines count={5} label="Loading pipeline sessions…" />;
	return (
		<EmptyState
			action={
				<Link className={buttonClassName('secondary')} to="/runs">
					Runs
					<ArrowRight className="h-3.5 w-3.5" />
				</Link>
			}>
			No finished pipeline sessions yet.
		</EmptyState>
	);
}

// Without this line a card with finished rows would look as if nothing waited.
function WaitingUnknown({ onRetry }: { onRetry: () => void }) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-1 pb-2">
			<p className={`text-sm ${toneText.amber}`} role="alert">
				Couldn&apos;t load what waits for you.
			</p>
			<Button className="text-xs" onClick={onRetry} variant="secondary">
				<RefreshCw className="h-3.5 w-3.5" />
				Retry
			</Button>
		</div>
	);
}

interface RecentSessionsCardProps extends SessionsQuery {
	sessions: PipelineSessionRecord[];
	waiting: PipelineSessionRecord[];
	/** True when what waits could not be loaded and nothing earlier is known. */
	waitingFailed: boolean;
}

/** Finished pipeline sessions, each with what it came to: those that wait for somebody first. */
export function RecentSessionsCard({
	sessions,
	waiting,
	waitingFailed,
	...query
}: RecentSessionsCardProps) {
	// Nothing is listed until both lists are there, or the rows would jump when the waiting ones come.
	const shown = query.isLoading ? [] : shownSessions(waiting, sessions);
	return (
		<Card variant="panel">
			<CardHeader
				action={
					<Link className={cardHeaderLinkClass} to="/runs">
						Runs
						<ArrowRight className="h-3.5 w-3.5" />
					</Link>
				}
				description="What waits for you first, then the newest finished pipeline sessions."
				icon={<Workflow className={`h-4 w-4 ${toneText.teal}`} />}
				title="Recent Sessions"
			/>
			<OverflowScroller
				ariaLabel="Recent pipeline sessions"
				className={`-mx-2 px-2 ${tableMeasureClass}`}
				scrollerClassName="text-sm">
				{waitingFailed ? <WaitingUnknown onRetry={query.onRetry} /> : null}
				{shown.length > 0 ? (
					<ul
						aria-label="Recent pipeline session outcomes"
						className="divide-y divide-border">
						{shown.map((session) => (
							<SessionRow key={session.id} session={session} />
						))}
					</ul>
				) : (
					<NoSessions {...query} />
				)}
			</OverflowScroller>
		</Card>
	);
}
