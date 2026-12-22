import type { RunLauncher } from 'aidd-shared/contracts/launcher';

import { parseLauncherLabel } from 'aidd-shared/contracts/launcher';
import { t } from 'elysia';

import { HttpError } from '../services/errors.ts';

/**
 * The `launcher` field of a launch route's body. It is loose in the schema on purpose: a schema
 * failure answers a generic "Request validation failed", and the record asks for a 400 that names
 * the field, which `requireCallerLauncher` gives.
 */
export const launcherBodyField = t.Optional(t.Unknown());

/**
 * The body of a launch route that takes nothing else (Run now, a suggestion's launch). Optional as
 * a whole, so a request with no body at all still reaches `requireCallerLauncher` and gets the
 * named 400.
 */
export const launcherOnlyBody = t.Optional(t.Object({ launcher: launcherBodyField }));

/**
 * The launcher a caller named, or a 400 naming the field. Every launch route calls this before
 * any service runs, so a refused request creates no run, session, process or worktree.
 * @param value The body's `launcher`.
 * @returns The caller's launcher, trimmed.
 */
export function requireCallerLauncher(value: unknown): RunLauncher {
	const parsed = parseLauncherLabel(value);
	if (!parsed.ok) throw new HttpError(parsed.reason, 400);
	return { label: parsed.label, source: 'caller' };
}
