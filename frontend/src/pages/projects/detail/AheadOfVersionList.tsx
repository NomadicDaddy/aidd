import type { CompletedAheadOfVersion } from '../../../api/types/projects/milestones.ts';

import { toneText } from '../../../lib/tones.ts';
import { proseMeasureClass } from '../../../lib/typography.ts';

const SHOWN = 8;

/** The sentence above the list: how many, and the fix Convention A asks. */
function summary(entries: CompletedAheadOfVersion[]): string {
	const one = entries.length === 1;
	const appVersion = entries[0]?.appVersion ?? null;
	const app = appVersion === null ? '' : ` (the app is at ${appVersion})`;
	return `${entries.length} completed record${one ? ' sits' : 's sit'} in a later milestone than ${one ? 'it' : 'they'} can have shipped in${app}. A completed record belongs in the milestone it shipped in: stamp its shippedVersion and move it back.`;
}

/** What is wrong with one record's placement, after its name and milestone. */
function entryNote(entry: CompletedAheadOfVersion): string {
	if (entry.expectedMilestone === null) return ', no shippedVersion';
	return `, shipped in ${entry.shippedVersion ?? '?'}: belongs in ${entry.expectedMilestone}`;
}

/**
 * Completed records placed later than they can have shipped, in plain words with the fix each one
 * needs. Amber and informational: the coding gate never waits on a completed record, so this is
 * roadmap accounting under Convention A (Phillip #34088), not stranded work.
 */
export function AheadOfVersionList({ entries }: { entries: CompletedAheadOfVersion[] }) {
	if (entries.length === 0) return null;
	return (
		<div className="space-y-1">
			<p className={`${proseMeasureClass} text-sm text-muted-foreground`}>
				{summary(entries)}
			</p>
			<ul className={`space-y-0.5 text-xs ${toneText.amber}`}>
				{entries.slice(0, SHOWN).map((entry) => (
					<li key={entry.featureDirectory}>
						<span className="font-mono">{entry.featureDirectory}</span> (
						{entry.milestone}){entryNote(entry)}
					</li>
				))}
			</ul>
			{entries.length > SHOWN ? (
				<p className="text-xs text-muted-foreground">…and {entries.length - SHOWN} more.</p>
			) : null}
		</div>
	);
}
