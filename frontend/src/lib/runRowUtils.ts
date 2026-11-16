import type { MouseEvent } from 'react';

import type { RunRecord } from '../api/types.ts';

export type RunLiveness = 'idle' | 'live' | 'no_heartbeat' | 'stalled' | 'unknown';

// Split so a selected container keeps the pointer affordance without a hover tint fighting its
// selected background.
export const containerSelectableClass = 'cursor-pointer';
export const containerHoverClass = 'hover:bg-muted';
// One definition for the four surfaces that render a selected execution (desktop run row, mobile
// run card, session row, step sub-row). The inset bar is already token-driven; the fill now is too,
// so the selected state re-themes instead of staying a fixed teal wash.
export const containerSelectedClass =
	'bg-accent-muted shadow-[inset_4px_0_0_var(--accent)]' as const;

// The NAME column's fixed leading slot. Run rows render it empty, single-step sessions render the
// Workflow icon and multi-step sessions render the expand chevron — reserving the width on every
// row is what keeps the three row types sharing one left edge.
export const leadingSlotClass = 'flex w-6 shrink-0 items-center justify-center' as const;

// The execution tables' two tiers, measured on the table's own card (`@container/execution`).
// Below 75rem (a run open beside the tables, or a 1440 window) the six fixed tracks left Name
// 136-278px and every recipe name truncated, so Project and Kind leave their columns and ride on
// the name cell's date line instead (remediation-20261115-runs-table-row-space, Phillip #52870).
// The cells stay in the DOM and the header hides with them, so the fixed layout drops the whole
// column rather than shifting later cells left.
export const wideOnlyColumnClass = '@max-[75rem]/execution:hidden' as const;
export const narrowOnlyMetaClass = 'hidden @max-[75rem]/execution:inline' as const;
export const narrowOnlyCellClass = 'hidden @max-[75rem]/execution:table-cell' as const;

// Pointer-only convenience target. The row/card is not focusable and emulates no keys, so it adds
// neither a tab stop nor a second accessible control — ConsoleSelectionButton stays the semantic
// selection control. Clicks landing on a nested link or button belong to that control instead.
export function containerSelectionHandler(
	onSelect: () => void,
): (event: MouseEvent<HTMLElement>) => void {
	return (event) => {
		if ((event.target as HTMLElement).closest('a,button')) return;
		onSelect();
	};
}

// Thresholds tuned to the 15s active-runs poll (ACTIVE_RUNS_POLL_MS): a healthy run's heartbeat
// age never exceeds roughly one poll interval plus jitter between refreshes, so 'live' must sit
// comfortably above 15s to avoid false amber. 'stalled' matches the backend's
// CLI_ACTIVE_RUN_STALE_MS (120s), the same startup grace the backend gives a run with no
// heartbeat. A test pins the two equal, since the shared constant's module isn't browser-safe.
const LIVE_MAX_AGE_MS = 45_000;
export const STALLED_MIN_AGE_MS = 120_000;

export function runLiveness(run: RunRecord, now: number): RunLiveness {
	if (run.status !== 'running') return 'unknown';
	// No heartbeat at all: "Starting…" inside the startup grace. Past it, the backend now leaves the
	// run running while its process may be alive (a slow child, or a null pid it can't judge), so the
	// panel says so instead of "Starting…" forever, and a person can stop it.
	if (run.heartbeatAt === null) {
		return now - run.startedAt > STALLED_MIN_AGE_MS ? 'no_heartbeat' : 'unknown';
	}
	const age = now - run.heartbeatAt;
	if (age <= LIVE_MAX_AGE_MS) return 'live';
	if (age < STALLED_MIN_AGE_MS) return 'idle';
	return 'stalled';
}

// The CLI heartbeat state is a compact machine string (e.g. 'agent:tool_call'); render it as a
// short human phrase ('tool call') for the at-a-glance current-activity line.
export function formatActivityState(state: null | string): null | string {
	if (!state) return null;
	const trimmed = state
		.replace(/^agent:/, '')
		.replaceAll('_', ' ')
		.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function formatHeartbeatAge(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return `${minutes}m ${seconds % 60}s`;
}

// A failure reason is the one cell whose value the reader came for, and it lands in the STATUS
// column — the narrowest column that carries free text. A single `truncate` line capped at 16rem
// with the full text nowhere would be roughly a ninth of a sentence, with no tooltip in the
// ancestry to recover the rest. Two lines is what the column can give without taking width off the
// execution identity beside it, and the `title` carries the whole of it. Rows carrying one always
// pair this class with `title={message}`.

export function runRuntimeDetail(run: RunRecord): string {
	return run.mode ? `mode ${run.mode}` : '—';
}

// The selection button shows the run mode, so WCAG 2.5.3 (Label in Name) requires that same text
// inside the accessible name — a name built only from the project name would not match what a
// speech-input user reads on screen. Shared so desktop rows and mobile cards cannot drift.
// `mode` is widened past RunRecord's non-nullable field to match the `?? 'Run'` fallback the rows
// already carry for payloads that omit the field.
export function consoleSelectionLabel(run: {
	id?: string;
	mode: null | RunRecord['mode'];
	projectName: string;
	source?: RunRecord['source'];
	summary?: null | string;
}): string {
	return `Show ${runDisplayName(run)} for ${run.projectName} in Live Console`;
}

export function runDisplayName(run: {
	id?: string;
	mode: null | RunRecord['mode'];
	source?: RunRecord['source'];
	summary?: null | string;
}): string {
	if (run.source !== 'director') return run.mode ?? 'Run';
	return run.summary ?? (run.id ? `Director cycle ${run.id.slice(-8)}` : 'Director cycle');
}

/**
 * Every source names itself. A scheduled run once read "Web" here, beside a trigger line saying aidd
 * started it on its own, because every source but cli and director fell through to Web. The switch
 * is exhaustive so a new source fails typecheck instead of borrowing another's name.
 */
export function runSourceLabel(run: Pick<RunRecord, 'source'>): string {
	switch (run.source) {
		case 'cli':
			return 'CLI';
		case 'director':
			return 'Director';
		case 'scheduled':
			return 'Scheduled';
		case 'web':
			return 'Web';
	}
}
