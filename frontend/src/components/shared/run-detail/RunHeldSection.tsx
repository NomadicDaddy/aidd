import type { RunHeldWork, RunRecord } from '../../../api/types.ts';

import { useRunHeldWork } from '../../../hooks/useCommits.ts';
import { microLabelClass } from '../../../lib/typography.ts';
import { HeldWorkNote } from '../HeldWorkNote.tsx';
import { MetadataItem } from './runDetailParts.tsx';

// For a step, or a run on its own, that joined a hold without adding to it.
const NOTHING_HELD_FROM_STEP =
	"This branch holds earlier steps' work. Nothing from this step is held for review.";
const NOTHING_HELD_FROM_RUN =
	"This branch holds earlier runs' work. Nothing from this run is held for review.";

/**
 * Where a finished run's work is held for review. A run on its own says how to land it; a step of a
 * session leaves that to the session's report, which shows it once the session has ended.
 */
export function RunHeldSection({ run }: { run: RunRecord }) {
	const held = useRunHeldWork(run).data?.held;
	return held === undefined ? null : <RunHeldLines held={held} />;
}

/** {@link RunHeldSection}'s lines for a run whose work is held. */
export function RunHeldLines({ held }: { held: RunHeldWork }) {
	const worktree = (
		<MetadataItem className="col-span-full" label="Worktree" mono value={held.worktree} />
	);
	if (!held.includesThisRun)
		return (
			<section className="space-y-2">
				<dl className="grid grid-cols-1 gap-2">
					<MetadataItem label="Branch" mono value={held.branch} />
				</dl>
				<p className="text-xs text-muted-foreground">
					{held.command === undefined ? NOTHING_HELD_FROM_STEP : NOTHING_HELD_FROM_RUN}
				</p>
			</section>
		);
	if (held.command !== undefined)
		return (
			<section className="space-y-2">
				<HeldWorkNote held={{ branch: held.branch, command: held.command }} />
				<dl className="grid grid-cols-1 gap-2">
					<MetadataItem label="Head" mono value={held.head} />
					{worktree}
				</dl>
			</section>
		);
	return (
		<section className="space-y-2">
			<div className={`${microLabelClass} text-muted-foreground`}>Held for review</div>
			<dl className="grid grid-cols-1 gap-2">
				<MetadataItem label="Branch" mono value={held.branch} />
				<MetadataItem label="Branch head now" mono value={held.head} />
				{worktree}
			</dl>
		</section>
	);
}
