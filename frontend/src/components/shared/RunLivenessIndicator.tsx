import type { RunRecord } from '../../api/types.ts';

import {
	formatActivityState,
	formatHeartbeatAge,
	runLiveness,
	type RunLiveness,
} from '../../lib/runRowUtils.ts';
import { type Tone } from '../../lib/tones.ts';
import { StatusDot } from '../ui/badge.tsx';

const LIVENESS_TONE: Record<RunLiveness, Tone> = {
	idle: 'amber',
	live: 'emerald',
	no_heartbeat: 'red',
	stalled: 'red',
	unknown: 'neutral',
};

function livenessLabel(liveness: RunLiveness, ageMs: null | number): string {
	const age = ageMs === null ? '' : ` ${formatHeartbeatAge(ageMs)}`;
	switch (liveness) {
		case 'idle':
			return `No heartbeat${age}`;
		case 'live':
			return 'Live';
		case 'no_heartbeat':
			return `No heartbeat since start${age}`;
		case 'stalled':
			return `Stalled${age}`;
		case 'unknown':
			return 'Starting…';
	}
}

/** The age to show and the tooltip. With no heartbeat ever, a run past its startup grace shows
 * the time since it started. */
function heartbeatAgeAndTitle(
	run: RunRecord,
	liveness: RunLiveness,
	now: number,
): { ageMs: null | number; title: string } {
	if (run.heartbeatAt !== null) {
		const ageMs = Math.max(0, now - run.heartbeatAt);
		return { ageMs, title: `Last heartbeat ${formatHeartbeatAge(ageMs)} ago` };
	}
	if (liveness === 'no_heartbeat') {
		return {
			ageMs: Math.max(0, now - run.startedAt),
			title: 'No heartbeat since the run started. It is left running while its process may be alive; stop it if it is stuck.',
		};
	}
	return { ageMs: null, title: 'No heartbeat received yet' };
}

/**
 * At-a-glance liveness for an active run: a colored dot (green ticking = healthy, amber = no
 * recent heartbeat, red = stalled past the reap threshold) plus the heartbeat age and the
 * agent's current activity. This is what lets a healthy long-running run be told apart from a
 * hung one without reading logs or inspecting the process. Renders nothing for terminal runs.
 */
export function RunLivenessIndicator({ now, run }: { now: number; run: RunRecord }) {
	if (run.status !== 'running') return null;
	const liveness = runLiveness(run, now);
	const { ageMs, title } = heartbeatAgeAndTitle(run, liveness, now);
	const activity = formatActivityState(run.activityState);
	return (
		<div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
			<span className="inline-flex items-center gap-1" title={title}>
				<StatusDot pulse={liveness === 'live'} tone={LIVENESS_TONE[liveness]} />
				<span>{livenessLabel(liveness, ageMs)}</span>
			</span>
			{activity ? <span className="text-muted-foreground">· {activity}</span> : null}
		</div>
	);
}
