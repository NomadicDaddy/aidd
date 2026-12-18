import type { MaturityWaiver, ProjectArtifactRecord } from '../../../api/types.ts';

import { Badge } from '../../../components/ui/badge.tsx';
import { microLabelClass } from '../../../lib/typography.ts';
import { ArtifactInventoryRow } from './ArtifactInventoryRow.tsx';
import {
	artifactStatus,
	artifactViewerTarget,
	type ArtifactViewerTarget,
} from './artifactsUtils.ts';
import { waiverText } from './maturityOverviewUtils.ts';

interface ArtifactRowProps {
	disabled: boolean;
	onOpen?: ((target: ArtifactViewerTarget) => void) | undefined;
	onToggleSkip?: ((slug: string, skip: boolean) => void) | undefined;
	record: ProjectArtifactRecord;
	skipped: boolean;
	/**
	 * The maturity row's waiver, when this record is also a maturity row. It stands over the
	 * record's own check, as it does on the overview, so the row shows the decision and offers
	 * Restore rather than Waive again.
	 */
	waiver?: MaturityWaiver | undefined;
}

function statusBadge(
	record: ProjectArtifactRecord,
	skipped: boolean,
	waiver: MaturityWaiver | undefined,
) {
	// A deferral reads as the status badge MaturityArtifactRow gives it in the same list.
	if (waiver?.kind === 'deferred') return <Badge tone="neutral">deferred</Badge>;
	if (waiver || skipped) return <Badge tone="neutral">Not applicable</Badge>;
	const status = artifactStatus(record);
	return <Badge tone={status.tone}>{status.label}</Badge>;
}

/**
 * A `ProjectArtifactRecord` as an inventory row: this file decides what a project artifact's
 * identifier, label and badges are, and `ArtifactInventoryRow` decides how a row looks. The two
 * inventories on this tab render into the same list, so the second decision cannot be made twice.
 */
export function ArtifactRow({
	disabled,
	onOpen,
	onToggleSkip,
	record,
	skipped,
	waiver,
}: ArtifactRowProps) {
	const waived = skipped || waiver !== undefined;
	return (
		<ArtifactInventoryRow
			badges={
				<>
					{statusBadge(record, skipped, waiver)}
					<span className={`${microLabelClass} text-muted-foreground`}>
						{record.severity}
					</span>
				</>
			}
			disabled={disabled}
			identifier={record.path}
			label={record.label}
			mtime={record.mtime}
			note={waiver ? waiverText(waiver) : undefined}
			onOpen={onOpen}
			onToggleSkip={onToggleSkip ? () => onToggleSkip(record.label, !waived) : undefined}
			sizeBytes={record.exists ? record.sizeBytes : null}
			skipped={waived}
			viewerTarget={artifactViewerTarget(record)}
		/>
	);
}
