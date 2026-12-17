/**
 * Restrict-only marks for test phases
 * (remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures, Roger #102595).
 *
 * A worker may be admitted on its parent's phase endpoint only when that parent is Bun's parallel
 * coordinator, which never loads the preload and so never runs a test body. A phase process that
 * does run tests (a serial phase, or a one-file parallel phase) is admitted on its own pid, and
 * marks its phase before any test body runs. While the mark exists, nothing is admitted on that
 * phase through its ppid, so a `bun test` a test body starts is refused even if the phase process
 * has since died and its endpoint is still listed. run-tests clears the mark only after it closes
 * the phase endpoint.
 *
 * A mark can only refuse, never admit, so a file is allowed here (criterion 3 forbids files only as
 * proof of ownership). A leftover mark is inert: its phase nonce never recurs. A mark that cannot be
 * read for any reason but absence counts as present.
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface PhaseMarks {
	clear(name: string): void;
	/** Records that `name`'s own process runs tests; throws when it cannot. */
	mark(name: string): void;
	/** False only when no mark for `name` provably exists. */
	marked(name: string): boolean;
}

/** The mark name of phase `gen` of run `token` on checkout `key`. */
export function phaseMarkName(key: string, token: string, gen: string): string {
	return `aidd-test-run-${key}-p-${token}-${gen}`;
}

export function phaseMarksIn(dir: string): PhaseMarks {
	const path = (name: string): string => join(dir, name);
	return {
		// Best effort: a mark left behind is inert, since its phase nonce never recurs.
		clear: (name) => {
			try {
				rmSync(path(name), { force: true });
			} catch {
				// Left for nothing to read.
			}
		},
		mark: (name) => {
			mkdirSync(dir, { recursive: true });
			writeFileSync(path(name), '');
		},
		marked: (name) => {
			try {
				statSync(path(name));
				return true;
			} catch (err) {
				return (err as NodeJS.ErrnoException).code !== 'ENOENT';
			}
		},
	};
}

/** The marks every test process of this machine shares. */
export function defaultPhaseMarks(): PhaseMarks {
	return phaseMarksIn(join(tmpdir(), 'aidd-test-run-phases'));
}
