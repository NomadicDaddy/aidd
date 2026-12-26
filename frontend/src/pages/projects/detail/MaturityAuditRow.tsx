import { default as Ban } from 'lucide-react/dist/esm/icons/ban';
import { default as Play } from 'lucide-react/dist/esm/icons/play';
import { default as RotateCcw } from 'lucide-react/dist/esm/icons/rotate-ccw';

import type { MaturityAuditEntry, MaturityWaiver } from '../../../api/types.ts';

import { RelativeAge } from '../../../components/shared/RelativeAge.tsx';
import { Badge } from '../../../components/ui/badge.tsx';
import { Button } from '../../../components/ui/button.tsx';
import {
	auditCompletionBadge,
	auditFreshnessTitle,
	auditFreshnessTone,
	describeAuditAgeDays,
	waiverText,
} from './maturityOverviewUtils.ts';

interface MaturityAuditRowProps {
	disabled: boolean;
	entry: MaturityAuditEntry;
	onRun: (auditName: string) => void;
	onToggleSkip: (slug: string, skip: boolean) => void;
	waiver?: MaturityWaiver | undefined;
}

export function MaturityAuditRow({
	disabled,
	entry,
	onRun,
	onToggleSkip,
	waiver,
}: MaturityAuditRowProps) {
	const skipSlug = `audit:${entry.auditName}`;
	const skipped = entry.skipped;
	const waived = skipped || entry.deferred;
	const completionBadge = auditCompletionBadge(entry);
	return (
		<div className="grid items-center gap-2 rounded-md border border-border px-2.5 py-1.5 sm:grid-cols-[minmax(0,24rem)_max-content] sm:justify-start">
			<div className="flex min-w-0 items-center gap-2">
				<span className="truncate font-mono text-xs text-foreground">
					{entry.auditName}
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
				{skipped ? (
					<Badge casing="title" tone="neutral">
						skipped
					</Badge>
				) : (
					<>
						{/* A deferred audit stays in coverage, uncovered, so it keeps its evidence
						    beside the decision: a report that arrives later is visible here. */}
						{entry.deferred ? <Badge tone="neutral">deferred</Badge> : null}
						<span title={auditFreshnessTitle(entry)}>
							<Badge tone={auditFreshnessTone(entry.freshness)}>
								{entry.freshness.replace('_', ' ')}
							</Badge>
						</span>
						{describeAuditAgeDays(entry.ageDays) ? (
							<span className="text-xs text-muted-foreground">
								{describeAuditAgeDays(entry.ageDays)}
							</span>
						) : null}
						<Badge tone={completionBadge.tone}>{completionBadge.label}</Badge>
						{entry.lastCompletion?.finishedAt ? (
							<span className="text-xs text-muted-foreground">
								run <RelativeAge value={entry.lastCompletion.finishedAt} />
							</span>
						) : null}
						{/* The newest report of any kind, an unavailable attempt's included; freshness
						    keeps its own date, from the newest report that counts as evidence. */}
						{entry.latestReportFileAt ? (
							<span className="text-xs text-muted-foreground">
								report <RelativeAge value={entry.latestReportFileAt} />
							</span>
						) : null}
					</>
				)}
				{skipped ? null : (
					<Button
						disabled={disabled}
						onClick={() => onRun(entry.auditName)}
						size="compact"
						title={`Run ${entry.auditName} audit`}
						variant="ghost">
						<Play className="h-3.5 w-3.5" />
						Run
					</Button>
				)}
				<Button
					disabled={disabled}
					onClick={() => onToggleSkip(skipSlug, !waived)}
					size="compact"
					title={waived ? 'Restore audit' : 'Mark audit not applicable or deferred'}
					variant={waived ? 'ghost' : 'secondary'}>
					{waived ? (
						<>
							<RotateCcw className="h-3.5 w-3.5" />
							Restore
						</>
					) : (
						<>
							<Ban className="h-3.5 w-3.5" />
							Waive…
						</>
					)}
				</Button>
			</div>
			{waiver ? (
				<p className="text-xs text-muted-foreground sm:col-span-2">{waiverText(waiver)}</p>
			) : null}
		</div>
	);
}
