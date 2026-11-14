import type { AuditDefinition } from '../../../api/types.ts';

import { DisclosureMarker } from '../../../components/shared/DisclosureMarker.tsx';
import { FilePath } from '../../../components/shared/FilePath.tsx';
import { Badge } from '../../../components/ui/badge.tsx';
import { Button } from '../../../components/ui/button.tsx';
import { Card } from '../../../components/ui/card.tsx';
import { Checkbox } from '../../../components/ui/checkbox.tsx';
import { describeChangePotential } from '../../../lib/auditPresentation.ts';
import { toneText } from '../../../lib/tones.ts';
import { touchTargetBoxClass, touchTargetTextClass } from '../../../lib/touchTarget.ts';
import { microLabelClass } from '../../../lib/typography.ts';
import {
	auditCatalogCardId,
	auditFileName,
	bucketsColumnLabel,
	reportsColumnLabel,
} from '../auditsUtils.ts';
import { OutcomeCostCell, OutcomeRateCell, ReportCounts } from './catalogCells.tsx';

interface CatalogCardsProps {
	allSelected: boolean;
	definitions: AuditDefinition[];
	highlightSelected: boolean;
	onClearAll: () => void;
	onJumpToMatrix: () => void;
	onSelect: (name: string) => void;
	onSelectAll: () => void;
	onToggleSelected: (name: string) => void;
	selectedAudit: null | string;
	selectedAuditNames: string[];
}

/**
 * The catalog below `xl`, where the table's seven columns do not fit.
 *
 * Split out of `CatalogTable.tsx` when the units moved into the column headers: the two renderings
 * share their data and nothing else, and together they crossed the per-file line cap.
 */
export function CatalogCards({
	allSelected,
	definitions,
	highlightSelected,
	onClearAll,
	onJumpToMatrix,
	onSelect,
	onSelectAll,
	onToggleSelected,
	selectedAudit,
	selectedAuditNames,
}: CatalogCardsProps) {
	return (
		<div className="space-y-2 xl:hidden">
			{definitions.length > 0 ? (
				// Left, not right: this row only exists below `xl`, so the button is the only thing
				// on its line at every width it is drawn at and `justify-end` had no counterparty
				// to sit opposite — at 390 it floated over 278px of the 358px rail. On the left it
				// sits above the checkbox column it operates on, sharing the rail the cards below
				// already use. Nothing changes wide, because the table replaces this above `xl`.
				<div className="flex">
					<Button
						onClick={allSelected ? onClearAll : onSelectAll}
						size="compact"
						variant="secondary">
						{allSelected ? 'Unselect All' : 'Select All'}
					</Button>
				</div>
			) : null}
			{definitions.map((item) => {
				const open = selectedAudit === item.name;
				const active = highlightSelected && open;
				return (
					<Card
						aria-label={item.name}
						className={`w-full p-3 text-left ${active ? 'border-accent bg-accent-muted text-accent-muted-foreground' : ''}`}
						key={item.name}
						role="group">
						<div className="flex items-start justify-between gap-2">
							{/* `max-sm:gap-4`: the checkbox hit box expands fourteen pixels each way, and at
							    `gap-2` the audit button eight pixels to its right is a later sibling
							    that paints over six of them — a 44px box with a 38px hit area. Sixteen
							    clears the expansion. */}
							<div className="flex min-w-0 items-start gap-2 max-sm:gap-4">
								{/* The one checkbox in the app with no `<label>` around it: the card's
								    text is a button that opens the audit, so it cannot also toggle
								    selection. With no label to enlarge, the 16px box is the whole
								    target and its hit area has to grow around it — so this adds the
								    label the card does not otherwise need, purely as the hit area.
								    The expansion cannot go on the `<input>`: Chrome drops padding on
								    a native checkbox, so it stayed 16x16 while the negative margin
								    pulled it into its neighbours. */}
								<label className={`mt-1 ${touchTargetBoxClass}`}>
									<Checkbox
										aria-label={`Select ${item.name} for launch`}
										checked={selectedAuditNames.includes(item.name)}
										disabled={!item.enabled}
										onChange={() => onToggleSelected(item.name)}
									/>
								</label>
								{/* `max-sm:min-h-11`, not the text expansion: this button is two stacked
								    lines and already has a height (40px), so it takes the floor the
								    same way the `Button` scale does. The text expansion is for a
								    glyph-height box with no height to raise. */}
								<button
									aria-pressed={open}
									className="min-w-0 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-sm:min-h-11 max-sm:min-w-11"
									id={auditCatalogCardId(item.name)}
									onClick={() => onSelect(item.name)}
									type="button">
									<span
										className="block truncate font-mono font-medium text-foreground"
										title={item.name}>
										{item.name}
									</span>
									<FilePath
										className="block truncate text-xs text-muted-foreground"
										path={auditFileName(item.path)}
										title={item.path}
									/>
								</button>
							</div>
							<div className="shrink-0">
								{item.changePotential ? (
									<Badge tone="neutral">{item.changePotential.band}</Badge>
								) : null}
							</div>
						</div>
						<dl className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2 text-xs">
							<div className="space-y-1">
								<dt className={`text-muted-foreground ${microLabelClass}`}>
									Change score
								</dt>
								<dd
									className={`tabular-nums ${item.changePotential?.band === 'High' ? toneText.teal : 'text-foreground'}`}
									title={
										item.changePotential
											? describeChangePotential(item.changePotential)
											: undefined
									}>
									{item.changePotential ? item.changePotential.score : '—'}
								</dd>
							</div>
							<div className="space-y-1">
								<dt className={`text-muted-foreground ${microLabelClass}`}>
									Applicable projects
								</dt>
								<dd className="text-foreground tabular-nums">
									{item.applicableProjectCount}
								</dd>
							</div>
							<div className="space-y-1">
								<dt className={`text-muted-foreground ${microLabelClass}`}>
									{bucketsColumnLabel}
								</dt>
								<dd>
									<button
										aria-label={`View ${item.name} in the applicability matrix (${item.applicableBucketCount} of 7 buckets)`}
										className={`inline-flex items-center justify-start rounded-sm text-left text-xs text-accent tabular-nums hover:underline max-sm:min-w-11 ${touchTargetTextClass}`}
										onClick={(event) => {
											event.stopPropagation();
											onJumpToMatrix();
										}}
										type="button">
										{item.applicableBucketCount}
									</button>
								</dd>
							</div>
						</dl>
						<details className="group mt-3 border-t border-border/70 pt-2 text-xs">
							<summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 font-medium text-foreground marker:content-none sm:min-h-8">
								<DisclosureMarker />
								Outcome details
							</summary>
							<dl className="grid grid-cols-2 gap-x-3 gap-y-2 pt-2">
								<div className="col-span-2 space-y-1">
									<dt className={`text-muted-foreground ${microLabelClass}`}>
										Acceptance
									</dt>
									<dd>
										<OutcomeRateCell
											degradedProjects={item.outcome?.degradedProjects}
											denominatorLabel="decided"
											rate={item.outcome?.acceptanceRate}
										/>
									</dd>
								</div>
								<div className="col-span-2 space-y-1">
									<dt className={`text-muted-foreground ${microLabelClass}`}>
										Recurrence
									</dt>
									<dd>
										<OutcomeRateCell
											denominatorLabel="remediated"
											rate={item.outcome?.recurrenceRate}
										/>
									</dd>
								</div>
								<div className="col-span-2 space-y-1">
									<dt className={`text-muted-foreground ${microLabelClass}`}>
										Cost per accepted finding
									</dt>
									<dd>
										<OutcomeCostCell definition={item} />
									</dd>
								</div>
								<div className="col-span-2 space-y-1">
									<dt className={`text-muted-foreground ${microLabelClass}`}>
										{reportsColumnLabel}
									</dt>
									<dd className="text-xs">
										<ReportCounts definition={item} />
									</dd>
								</div>
							</dl>
						</details>
					</Card>
				);
			})}
		</div>
	);
}
