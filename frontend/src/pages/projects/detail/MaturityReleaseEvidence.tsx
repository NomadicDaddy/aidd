import type { ReleaseEvidence } from '../../../api/types.ts';

import { RELEASE_EVIDENCE_SCOPE, releaseEvidenceLines } from './releaseEvidenceLines.ts';

interface MaturityReleaseEvidenceProps {
	deploymentExpected: boolean;
	evidence: ReleaseEvidence;
}

/** What the local tags point at, under the Release evidence stage's rows. */
export function MaturityReleaseEvidence({
	deploymentExpected,
	evidence,
}: MaturityReleaseEvidenceProps) {
	return (
		<div className="space-y-0.5 border-t border-border pt-1.5 text-xs text-muted-foreground">
			{releaseEvidenceLines(evidence, deploymentExpected).map((line) => (
				<p className="break-words" key={line}>
					{line}
				</p>
			))}
			<p className="italic">{RELEASE_EVIDENCE_SCOPE}</p>
		</div>
	);
}
