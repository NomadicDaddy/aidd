import type { TelemetryProjectCostRow } from '../../api/types.ts';

import { DisclosureMarker } from '../../components/shared/DisclosureMarker.tsx';
import { EmptyState } from '../../components/shared/EmptyState.tsx';
import { FilePath } from '../../components/shared/FilePath.tsx';
import { Card } from '../../components/ui/card.tsx';
import { formatRelativeAge } from '../../lib/formatters.ts';
import { formatProjectCost, projectCostCoverage } from './projectCostPresenter.ts';

/**
 * Unpriced projects shown before the rest fold away. Every priced project always shows; past
 * these, a tail of projects with nothing to report ran the left column 374-590px below the right
 * one at 2250x1309 (each two-up row is about 106px), the void LeaderboardCard closed by halving
 * its own row count.
 */
const LEAD_UNPRICED = 3;

/**
 * Every priced row and the first LEAD_UNPRICED unpriced ones lead; the rest fold away. The server
 * orders rows by cost, then invocation count, so the unpriced rows kept are the busiest ones; order
 * is preserved across the split.
 */
function splitLead(rows: TelemetryProjectCostRow[]): {
	lead: TelemetryProjectCostRow[];
	rest: TelemetryProjectCostRow[];
} {
	const lead: TelemetryProjectCostRow[] = [];
	const rest: TelemetryProjectCostRow[] = [];
	let unpricedShown = 0;
	for (const row of rows) {
		if (row.costedInvocationCount > 0) {
			lead.push(row);
		} else if (unpricedShown < LEAD_UNPRICED) {
			lead.push(row);
			unpricedShown += 1;
		} else {
			rest.push(row);
		}
	}
	return { lead, rest };
}

/**
 * Reported spend per project over the window the toolbar selects.
 *
 * Every figure comes from the server aggregation over the full filtered invocation set, not from
 * the Recent invocations table below: that table is capped at the latest 50 rows, so summing it in
 * the browser would quietly report a fraction of the window as the whole of it.
 */
export function ProjectCostCard({ rows }: { rows: TelemetryProjectCostRow[] }) {
	if (rows.length === 0) {
		return <EmptyState>No project invocations in the selected filters.</EmptyState>;
	}
	const costs = rows.map((row) => row.costUsd);
	const max = Math.max(...costs, 0);
	// The same rule the leaderboard uses: a bar scaled against the maximum says nothing when every
	// row holds the same figure, and says nothing at all when no row reported cost.
	const ranks = max > 0 && max !== Math.min(...costs);
	const listClass = `grid grid-cols-[minmax(0,1fr)] gap-2 ${rows.length > 1 ? '@min-[45rem]:grid-cols-2' : ''}`;
	const { lead, rest } = splitLead(rows);
	return (
		<div>
			<ol className={listClass}>
				{lead.map((row) => (
					<ProjectCostItem key={row.projectPath} max={max} ranks={ranks} row={row} />
				))}
			</ol>
			{rest.length > 0 ? (
				<details className="group mt-2">
					<summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-sm text-xs text-muted-foreground tabular-nums marker:content-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-0">
						<DisclosureMarker />
						<span className="group-open:hidden">
							Show {rest.length} more {rest.length === 1 ? 'project' : 'projects'}
						</span>
						<span className="hidden group-open:inline">Show fewer projects</span>
					</summary>
					<ol className={`mt-2 ${listClass}`}>
						{rest.map((row) => (
							<ProjectCostItem
								key={row.projectPath}
								max={max}
								ranks={ranks}
								row={row}
							/>
						))}
					</ol>
				</details>
			) : null}
		</div>
	);
}

function ProjectCostFigure({ row }: { row: TelemetryProjectCostRow }) {
	return (
		<div className="shrink-0 text-right">
			{/* The bold slot is for money. With no reading, a muted dash holds the column and the
			    caption below says why, once (the dash InvocationsTable uses for a missing duration). */}
			{row.costedInvocationCount > 0 ? (
				<div className="text-sm font-semibold text-foreground tabular-nums">
					{formatProjectCost(row)}
				</div>
			) : (
				<div aria-hidden="true" className="text-sm text-muted-foreground">
					—
				</div>
			)}
			<div className="text-2xs text-muted-foreground">{projectCostCoverage(row)}</div>
		</div>
	);
}

function ProjectCostBar({ max, row }: { max: number; row: TelemetryProjectCostRow }) {
	return (
		<div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
			<div
				aria-hidden="true"
				className="h-full rounded-full bg-accent"
				style={{ width: `${Math.round((row.costUsd / max) * 100)}%` }}
			/>
		</div>
	);
}

function ProjectCostItem({
	max,
	ranks,
	row,
}: {
	max: number;
	ranks: boolean;
	row: TelemetryProjectCostRow;
}) {
	return (
		<li className="min-w-0">
			<Card className="p-3" variant="sunken">
				<div className="flex items-baseline justify-between gap-3">
					<div className="min-w-0 flex-1">
						<p className="truncate text-sm font-medium text-foreground">
							{row.projectName}
						</p>
						<FilePath
							className="block truncate text-xs text-muted-foreground"
							path={row.projectPath}
						/>
					</div>
					<ProjectCostFigure row={row} />
				</div>
				{ranks ? <ProjectCostBar max={max} row={row} /> : null}
				<div className="mt-1.5 flex flex-wrap justify-between gap-2 text-2xs text-muted-foreground">
					<span className="tabular-nums">
						{row.invocationCount}{' '}
						{row.invocationCount === 1 ? 'invocation' : 'invocations'}
					</span>
					<span className="tabular-nums">
						last {formatRelativeAge(new Date(row.lastInvocationAt).toISOString())}
					</span>
				</div>
			</Card>
		</li>
	);
}
