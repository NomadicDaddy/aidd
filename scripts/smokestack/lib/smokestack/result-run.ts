/**
 * One gate run's entry in the result file (result-file.ts): written when the run starts, with every
 * selected step not yet run and no outcome, and again when it ends.
 *
 * Writing it never changes the gate's result. A failure to read the tree, take the lock or publish
 * is printed on stderr and the run goes on, with the exit code its steps decide. Outside a git work
 * tree there is no commit to record a result against, and nothing is written. After each write the
 * staging folder is removed if no writer is using it, so a run leaves none behind.
 *
 * smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
 * smokestack; every repository that takes it holds a byte-identical copy.
 */
import { randomUUID } from 'node:crypto';

import type { GateResult, Mode } from './gate.ts';

import {
	type Entry,
	nextSequence,
	type Outcome,
	RESULT_FILE,
	type RunPoint,
	tidyStaging,
	writeEntry,
} from './result-file.ts';
import { type Identity, ownIdentity } from './result-identity.ts';
import { readTree } from './result-tree.ts';

export interface ResultRun {
	/** Writes the run's end: its steps, its outcome and its exit code. */
	finish: (result: GateResult, exitCode: number) => void;
}

const NOTHING: ResultRun = { finish: () => undefined };

function warn(err: unknown): void {
	const reason = err instanceof Error ? err.message : String(err);
	console.error(
		`[WARN] smokestack could not write ${RESULT_FILE}: ${reason}. The run's result stands.`,
	);
}

/** Removes the staging folder if no writer is using it, and reports why when it cannot. */
function tidy(root: string): void {
	const left = tidyStaging(root);
	if (left !== null) {
		console.error(
			`[WARN] smokestack could not remove ${RESULT_FILE}'s staging folder: ${left}. ` +
				"The run's result stands.",
		);
	}
}

/**
 * Runs one write of the file, then removes the staging folder if no writer is using it, whether
 * the write returned or threw. A failed write is reported first and returns null; removing the
 * folder never throws, so it cannot hide the write's own error or turn a published entry into a
 * failure, and why it could not be removed is reported on its own line after it.
 */
function writeThenTidy<T>(root: string, write: () => T): null | T {
	let written: T;
	try {
		written = write();
	} catch (err) {
		warn(err);
		tidy(root);
		return null;
	}
	tidy(root);
	return written;
}

/** HEAD and the tree now, or null outside a work tree. */
function pointNow(root: string): null | RunPoint {
	const read = readTree(root);
	return read === null ? null : { at: new Date().toISOString(), ...read };
}

function outcomeOf(result: GateResult): Outcome {
	if (result.interrupted) return 'interrupted';
	return result.failures.length > 0 ? 'fail' : 'pass';
}

function finisher(root: string, who: Identity, started: Entry): ResultRun {
	return {
		finish: (result, exitCode) => {
			try {
				const end = pointNow(root);
				if (end === null) throw new Error('the repository is no longer a git work tree');
				const entry: Entry = {
					...started,
					end,
					exitCode,
					outcome: outcomeOf(result),
					// A result built without steps reports none: each keeps its started not-run.
					steps: result.steps ?? started.steps,
				};
				const written = writeThenTidy(root, () => writeEntry(root, who, () => entry));
				if (written !== null && !written.published) {
					console.info(
						`${RESULT_FILE}: a later ${started.mode} run's entry stands; this one is not written`,
					);
				}
			} catch (err) {
				warn(err);
			}
		},
	};
}

/**
 * Writes this run's started entry. `names` are the selected steps in order, the preflight first.
 * Returns what writes its end; after a failure here, or outside a work tree, that does nothing.
 */
export function startResult(root: string, mode: Mode, version: string, names: string[]): ResultRun {
	try {
		const start = pointNow(root);
		if (start === null) return NOTHING;
		const who = ownIdentity();
		const runId = randomUUID();
		const written = writeThenTidy(root, () =>
			writeEntry(root, who, (highest) => ({
				end: null,
				exitCode: null,
				mode: mode === 'fast' ? 'fast' : 'full',
				outcome: null,
				runId,
				runner: who,
				sequence: nextSequence(highest),
				start,
				steps: names.map((name) => ({
					durationMs: null,
					name,
					reason: null,
					status: 'not-run',
				})),
				version,
			})),
		);
		// A start that failed to publish writes no end.
		if (written === null) return NOTHING;
		return finisher(root, who, written.entry);
	} catch (err) {
		warn(err);
		return NOTHING;
	}
}
