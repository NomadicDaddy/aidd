import { default as ArrowRight } from 'lucide-react/dist/esm/icons/arrow-right';
import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';
import { default as Workflow } from 'lucide-react/dist/esm/icons/workflow';
import { Link } from 'react-router';

import type { PipelineSessionRecord } from '../../api/types.ts';

import { EmptyState } from '../../components/shared/EmptyState.tsx';
import { SkeletonLines } from '../../components/shared/LoadingState.tsx';
import { OverflowScroller } from '../../components/shared/OverflowScroller.tsx';
import { RelativeAge } from '../../components/shared/RelativeAge.tsx';
import { SessionOutcomeBadge } from '../../components/shared/SessionOutcomeBadge.tsx';
import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { Card, CardHeader, cardHeaderLinkClass } from '../../components/ui/card.tsx';
import { sessionExplanation } from '../../lib/pipelineSessionOutcome.ts';
import { tableMeasureClass } from '../../lib/tableStyles.ts';
import { toneText } from '../../lib/tones.ts';
import { touchTargetTextClass } from '../../lib/touchTarget.ts';

const MAX_ITEMS = 5;

function SessionRow({ session }: { session: PipelineSessionRecord }) {
	const explanation = sessionExplanation(session);
	return (
		<li className="px-1 py-2">
			<div className="flex flex-wrap items-baseline justify-between gap-x-2">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<SessionOutcomeBadge session={session} />
					<Link
						className={`truncate font-medium text-foreground hover:text-accent ${touchTargetTextClass}`}
						title={session.recipeName}
						to={`/pipeline-sessions/${session.id}`}>
						{session.recipeName}
					</Link>
					<span className="truncate text-muted-foreground">{session.projectName}</span>
				</div>
				<span className="shrink-0 text-xs text-muted-foreground">
					<RelativeAge value={session.completedAt ?? session.startedAt} />
				</span>
			</div>
			{explanation === null ? null : (
				<p
					className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground"
					title={explanation.text}>
					{explanation.text}
				</p>
			)}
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

/** The latest finished pipeline sessions, each with what it came to. */
export function RecentSessionsCard({
	sessions,
	...query
}: { sessions: PipelineSessionRecord[] } & SessionsQuery) {
	const finished = sessions.filter((session) => session.outcome !== null).slice(0, MAX_ITEMS);
	return (
		<Card variant="panel">
			<CardHeader
				action={
					<Link className={cardHeaderLinkClass} to="/runs">
						Runs
						<ArrowRight className="h-3.5 w-3.5" />
					</Link>
				}
				description="The newest finished pipeline sessions, and what each one waits for."
				icon={<Workflow className={`h-4 w-4 ${toneText.teal}`} />}
				title="Recent Sessions"
			/>
			<OverflowScroller
				ariaLabel="Recent pipeline sessions"
				className={`-mx-2 px-2 ${tableMeasureClass}`}
				scrollerClassName="text-sm">
				{finished.length > 0 ? (
					<ul
						aria-label="Recent pipeline session outcomes"
						className="divide-y divide-border">
						{finished.map((session) => (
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
