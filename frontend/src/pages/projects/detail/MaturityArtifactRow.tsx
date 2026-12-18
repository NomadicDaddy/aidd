import type { MaturityArtifact } from '../../../api/types.ts';

import { Badge } from '../../../components/ui/badge.tsx';
import { microLabelClass } from '../../../lib/typography.ts';
import { ArtifactInventoryRow } from './ArtifactInventoryRow.tsx';
import { type ArtifactViewerTarget, maturityArtifactViewerTarget } from './artifactsUtils.ts';
import { artifactStatusLabel, artifactTone, waiverText } from './maturityOverviewUtils.ts';

interface MaturityArtifactRowProps {
	artifact: MaturityArtifact;
	disabled: boolean;
	/** Set when the group heading already says every entry is required. */
	hideRequired?: boolean;
	onOpen?: ((target: ArtifactViewerTarget) => void) | undefined;
	onToggleSkip?: ((slug: string, skip: boolean) => void) | undefined;
}

/**
 * A `MaturityArtifact` as an inventory row. The domain mapping lives here; the row's type treatment
 * lives in `ArtifactInventoryRow`, which is also what renders the project-artifact rows this list is
 * interleaved with.
 */
export function MaturityArtifactRow({
	artifact,
	disabled,
	hideRequired = false,
	onOpen,
	onToggleSkip,
}: MaturityArtifactRowProps) {
	// Either waiver offers Restore; the reason or decision shows beside the status.
	const waived = artifact.status === 'skipped' || artifact.status === 'deferred';
	return (
		<ArtifactInventoryRow
			badges={
				<>
					<Badge tone={artifactTone(artifact)}>{artifactStatusLabel(artifact)}</Badge>
					{artifact.required && !hideRequired ? (
						<span className={`${microLabelClass} text-muted-foreground`}>Required</span>
					) : null}
					{artifact.waiver ? (
						<span className="text-xs text-muted-foreground">
							{waiverText(artifact.waiver)}
						</span>
					) : null}
				</>
			}
			disabled={disabled}
			identifier={artifact.slug}
			label={artifact.label}
			mtime={artifact.mtime}
			onOpen={onOpen}
			onToggleSkip={onToggleSkip ? () => onToggleSkip(artifact.slug, !waived) : undefined}
			sizeBytes={null}
			skipped={waived}
			viewerTarget={maturityArtifactViewerTarget(artifact)}
		/>
	);
}
