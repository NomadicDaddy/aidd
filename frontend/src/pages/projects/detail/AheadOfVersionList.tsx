import type { CompletedAheadOfVersion } from '../../../api/types/projects/milestones.ts';

import { toneText } from '../../../lib/tones.ts';
import { proseMeasureClass } from '../../../lib/typography.ts';

const SHOWN = 8;

/**
 * The sentence above the list states only the problem; each line carries its own fix (Jimmy #56034).
 * The app's version matters only to an unstamped record, so it is named only when one is listed.
 */
function summary(entries: CompletedAheadOfVersion[]): string {
	const one = entries.length === 1;
	const unstamped = entries.find((entry) => entry.expectedMilestone === null);
	const app =
		unstamped?.appVersion === undefined || unstamped.appVersion === null
			? ''
			: ` (the app is at ${unstamped.appVersion})`;
	return `${entries.length} completed record${one ? ' sits' : 's sit'} in a later milestone than the one ${one ? 'it' : 'they'} shipped in${app}. Each line says where it belongs.`;
}

/** One record's problem and its fix, after its name and milestone. */
function entryNote(entry: CompletedAheadOfVersion): string {
	if (entry.expectedMilestone === null) {
		return `: above the app's ${entry.appVersion ?? 'version'}, with no shippedVersion. Stamp where it shipped and move it there, or say in shipsNothing why nothing shipped`;
	}
	return `: shipped in ${entry.shippedVersion ?? '?'}, so it belongs in ${entry.expectedMilestone}`;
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
