/**
 * The launcher label a run records beside its initiator
 * (remediation-20261219-run-launches-record-no-launcher).
 *
 * A caller of a launch route names itself in `launcher`. The panel has no identity to check that
 * against (bearerTokenGuard admits loopback callers without a token), so a caller's label is a
 * claim, shown as one. A run aidd starts by itself records a label derived from what started it,
 * and `LauncherSource` keeps the two apart: the code path sets it, never the label's text, so a
 * caller sending `schedule:7` is still a caller.
 */

import type { RunInitiator } from '../metadata/active-runs/provenance.ts';

/** Where a run's label came from: a caller named it, or aidd derived it. */
export type LauncherSource = 'caller' | 'derived';

/** A run's or session's launcher: the label, and whether a caller named it or aidd derived it. */
export interface RunLauncher {
	label: string;
	source: LauncherSource;
}

/**
 * Who caused a launch and who launched it, carried together down a launch path that starts more
 * than one run (a schedule's occurrence, a Director cycle), so each run records both.
 */
export interface LaunchProvenance {
	initiator: RunInitiator;
	launcher: RunLauncher;
}

/** The longest label, in code points, the same count SQLite's `length()` gives TEXT. */
export const LAUNCHER_MAX_LENGTH = 64;

/** The label the panel's own launch forms send for a person at the browser. */
export const PANEL_LAUNCHER = 'panel';

/** The field a launch request names itself in. */
export const LAUNCHER_FIELD = 'launcher';

const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/u;

export type LauncherParse = { label: string; ok: true } | { ok: false; reason: string };

/**
 * Check a label against the one rule both the API and the database enforce: a string that is 1
 * to 64 code points once trimmed. The trimmed form is what is stored, so a stored label never
 * starts or ends with whitespace (the database CHECK backs that up for the ASCII whitespace it
 * can name).
 * @param value The label as received.
 * @returns The trimmed label, or why it was refused.
 */
export function parseLauncherLabel(value: unknown): LauncherParse {
	if (value === undefined || value === null) {
		return {
			ok: false,
			reason: `${LAUNCHER_FIELD} is required: name who is launching this run`,
		};
	}
	if (typeof value !== 'string') {
		return { ok: false, reason: `${LAUNCHER_FIELD} must be a string` };
	}
	const label = value.trim();
	if (label.length === 0) {
		return { ok: false, reason: `${LAUNCHER_FIELD} must not be blank` };
	}
	// A label goes to logs, Telegram and the MCP server as well as the page, so nothing in it may
	// break a line or carry a control character: Unicode Cc (NUL, C0, DEL, C1) and U+2028/U+2029.
	// Read before the trim, which would quietly strip a trailing tab, newline or U+2028.
	if (CONTROL_OR_LINE_BREAK.test(value)) {
		return {
			ok: false,
			reason: `${LAUNCHER_FIELD} must not contain control characters or line breaks`,
		};
	}
	if ([...label].length > LAUNCHER_MAX_LENGTH) {
		return {
			ok: false,
			reason: `${LAUNCHER_FIELD} must be at most ${LAUNCHER_MAX_LENGTH} characters`,
		};
	}
	return { label, ok: true };
}

/**
 * The launcher aidd records for a run it started by itself, from what started it, such as
 * `schedule:<taskId>` or `chain:<parentRunId>`. It goes through the same rule as a caller's label,
 * so an id too long for it fails here instead of reaching the database.
 * @param label The derived label.
 * @returns The launcher, marked derived.
 */
export function derivedLauncher(label: string): RunLauncher {
	const parsed = parseLauncherLabel(label);
	if (!parsed.ok) throw new Error(`derived launcher ${JSON.stringify(label)}: ${parsed.reason}`);
	return { label: parsed.label, source: 'derived' };
}

/**
 * The two columns a run or session row stores a launcher in.
 * @param launcher The launcher to store.
 * @returns The `launcher` and `launcherSource` column values.
 */
export function launcherColumns(launcher: RunLauncher): {
	launcher: string;
	launcherSource: LauncherSource;
} {
	return { launcher: launcher.label, launcherSource: launcher.source };
}

/**
 * Read a stored label and source back into a launcher, or `null` when the row has none (a run
 * from before the columns, or one the panel didn't launch) or holds a source this build doesn't
 * know.
 * @param label The stored label.
 * @param source The stored source.
 * @returns The launcher, or `null`.
 */
export function storedLauncher(label: unknown, source: unknown): null | RunLauncher {
	if (typeof label !== 'string') return null;
	if (source !== 'caller' && source !== 'derived') return null;
	return { label, source };
}
