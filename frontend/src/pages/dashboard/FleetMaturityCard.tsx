import { default as ArrowRight } from 'lucide-react/dist/esm/icons/arrow-right';
import { default as Gauge } from 'lucide-react/dist/esm/icons/gauge';
import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';
import { Link } from 'react-router';

import type { DashboardProjectSummary } from '../../api/types.ts';
import type { MaturityState } from '../../api/types/maturity.ts';

import { EmptyState } from '../../components/shared/EmptyState.tsx';
import { FilterToolbarReadout } from '../../components/shared/FilterToolbarReadout.tsx';
import { SkeletonLines } from '../../components/shared/LoadingState.tsx';
import { MaturityRing } from '../../components/shared/MaturityRing.tsx';
import { OverflowScroller } from '../../components/shared/OverflowScroller.tsx';
import { Badge } from '../../components/ui/badge.tsx';
import { Button, buttonClassName } from '../../components/ui/button.tsx';
import { Card, CardHeader, cardHeaderLinkClass } from '../../components/ui/card.tsx';
import {
	coverageFraction,
	isFullyMatured,
	maturityRingLabel,
	maturityStateLabel,
} from '../../lib/maturityState.ts';
import { tableMeasureClass } from '../../lib/tableStyles.ts';
import { toneText } from '../../lib/tones.ts';
import { touchTargetTextClass } from '../../lib/touchTarget.ts';
import { DASHBOARD_CARD_MAX_ROWS } from './dashboard-shared.ts';

const STATE_ORDER: Record<MaturityState, number> = { complete: 1, gap: 0, unavailable: 2 };

/**
 * Projects with a known gap first, then complete ones, then those with no score, so the capped rows
 * show work left rather than projects nothing is known about. Within a state the order is by name,
 * never by coverage: each project's figure counts against its own profile's denominator, so a
 * higher number is not a better project (Jeb's maturity review, recommendation 2).
 */
function gapsFirst(projects: DashboardProjectSummary[]): DashboardProjectSummary[] {
	return [...projects].sort((left, right) => {
		const byState = STATE_ORDER[left.maturity.state] - STATE_ORDER[right.maturity.state];
		if (byState !== 0) return byState;
		return left.name.localeCompare(right.name);
	});
}

// How many projects are in each state: a count, not a mean over dissimilar denominators.
function fleetBadge(projects: DashboardProjectSummary[]): string {
	const count = (state: DashboardProjectSummary['maturity']['state']): number =>
		projects.filter((project) => project.maturity.state === state).length;
	const parts = [`${String(count('gap'))} with gaps`, `${String(count('complete'))} complete`];
	const unavailable = count('unavailable');
	if (unavailable > 0) parts.push(`${String(unavailable)} unavailable`);
	return parts.join(' · ');
}

// What the row says comes next: nothing for a complete ladder, the owed artifact (or the gap
// itself) for a gap, and no next step for a score that wasn't computed.
function nextStepLabel(maturity: DashboardProjectSummary['maturity']): string {
	switch (maturity.state) {
		case 'complete':
			return 'nothing';
		case 'gap':
			return maturity.nextArtifactLabel ?? maturityStateLabel(maturity);
		case 'unavailable':
			return 'Score not computed';
	}
}

function MaturityRow({ project }: { project: DashboardProjectSummary }) {
	const { maturity } = project;
	const nextStep = nextStepLabel(maturity);
	// emerald is claimed only by a complete checklist whose applicable evidence is all fresh, the
	// overview badge's own rule: a checklist settled by deferrals or stale evidence stays neutral.
	const fullyMatured = isFullyMatured(maturity);
	return (
		<div className="flex items-center gap-3 px-1 py-1.5">
			<MaturityRing
				ariaLabel={maturityRingLabel(project.name, maturity)}
				maturity={maturity}
				size={36}
			/>
			<div className="min-w-0 flex-1">
				<Link
					className={`block truncate font-medium text-foreground hover:text-accent ${touchTargetTextClass}`}
					to={`/projects/${project.routeId}`}>
					{project.name}
				</Link>
				<p className="truncate text-xs text-muted-foreground" title={nextStep}>
					Next: {nextStep}
				</p>
			</div>
			<div className="shrink-0 text-right">
				<Badge tone={fullyMatured ? 'emerald' : 'neutral'}>
					{maturity.state === 'unavailable' ? 'Unavailable' : coverageFraction(maturity)}
				</Badge>
				<p className="mt-0.5 text-xs text-muted-foreground">
					{maturityStateLabel(maturity)}
				</p>
			</div>
		</div>
	);
}

export function FleetMaturityCard({
	isError,
	isLoading,
	onRetry,
	projects,
}: {
	isError: boolean;
	isLoading: boolean;
	onRetry: () => void;
	projects: DashboardProjectSummary[];
}) {
	const ordered = gapsFirst(projects).slice(0, DASHBOARD_CARD_MAX_ROWS);
	return (
		<Card variant="panel">
			<CardHeader
				action={
					<Link className={cardHeaderLinkClass} to="/projects">
						Projects
						<ArrowRight className="h-3.5 w-3.5" />
					</Link>
				}
				badge={<Badge tone="neutral">{fleetBadge(projects)}</Badge>}
				description="Each project's evidence coverage and next step. Coverage counts against each project's own profile, so it does not rank projects."
				icon={<Gauge className={`h-4 w-4 ${toneText.teal}`} />}
				title="Fleet Maturity"
			/>
			{/* The readout gates itself on its container, not the viewport, so it needs one: with no
			    `@container` ancestor every one of its `@max-` variants is inert and the row keeps the
			    wide alignment at 390, where the caption was measured alone over 186px of a 324px card.
			    The card is the measure the count is counting against, so the card is the container. */}
			<div className="@container mb-3">
				<FilterToolbarReadout
					filtered={ordered.length}
					noun="projects"
					responsiveScope="viewport"
					total={projects.length}
				/>
			</div>
			<OverflowScroller
				ariaLabel="Fleet maturity by project"
				className={`-mx-2 px-2 ${tableMeasureClass}`}
				scrollerClassName="divide-y divide-border">
				{projects.length > 0 ? (
					ordered.map((project) => <MaturityRow key={project.id} project={project} />)
				) : isError ? (
					<EmptyState
						action={
							<Button className="text-xs" onClick={onRetry} variant="secondary">
								<RefreshCw className="h-3.5 w-3.5" />
								Retry
							</Button>
						}>
						Failed to load fleet maturity.
					</EmptyState>
				) : isLoading ? (
					<SkeletonLines count={6} label="Loading fleet maturity…" />
				) : (
					<EmptyState
						action={
							<Link className={buttonClassName('secondary')} to="/settings">
								Configure project roots
								<ArrowRight className="h-3.5 w-3.5" />
							</Link>
						}>
						No projects discovered.
					</EmptyState>
				)}
			</OverflowScroller>
		</Card>
	);
}
