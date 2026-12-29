import type { AgentEvent } from 'aidd-shared/backends/types';
import type { AiddStore } from 'aidd-shared/metadata/store';
import type { SelectedWork } from 'aidd-shared/modes/types';
import type { AgentRunResult } from 'aidd-shared/orchestrator/result';

import { parkWaitsOn } from 'aidd-shared/metadata/features';
import { readFeatureIfPresent } from 'aidd-shared/metadata/store/read-optional';

import { type AgentText, agentTexts } from '../../orchestrator/details/own-words.ts';

export interface BlockedVerificationAdmission {
	excerpt: string;
	phrase: string;
}

// Admissions that the feature's designated live/runtime verification was blocked or skipped.
// These only run against a response that simultaneously claims completed/passes:true, and a match
// parks the feature as blocked, so every pattern must be an unambiguous admission of
// "could not verify" — not general verification chatter. An agent that genuinely verified never
// needs these phrasings; one that could not must not claim passes:true (see the
// verification-blocked-should-park feature and the coding result contract's live-verification
// gate).
const blockedVerificationPatterns = [
	/\bverification (?:was|is|got) blocked\b/i,
	/\bverification (?:was |has been )?skipped\b/i,
	/\b(?:skipped|skipping) (?:the )?(?:live |browser |runtime |manual )?verification\b/i,
	/\b(?:live|browser|runtime|manual) verification could not\b/i,
	/\b(?:could not|couldn't|cannot|can't|unable to) (?:be )?(?:fully )?verif(?:y|ied)\b/i,
	/\bwas not verified\b/i,
	/\bcould not (?:be )?(?:run|executed) in[- ](?:this )?session\b/i,
	/\bmanual (?:browser |ui )?verification is (?:required|needed)\b/i,
	/\b(?:requires|needs) manual (?:browser |ui )?verification\b/i,
	/\bmust be verified manually\b/i,
	/\bhuman (?:should|must|needs to) verify\b/i,
];

export function admitsSkippedVerification(line: string): null | RegExpExecArray {
	for (const pattern of blockedVerificationPatterns) {
		const match = pattern.exec(line);
		if (match) return match;
	}
	return null;
}

// A file that cannot carry live behaviour: prose or an .aidd record, in a place that holds only
// documentation. Not every Markdown file (beazley.org renders posts/ and guides/ as pages,
// Morticia on #19035), and not every file under docs/ or .aidd/ (a script there still runs,
// Roger on #19037).
const documentationFile =
	/^(?:(?:\.aidd|docs)\/.*\.(?:md|txt)|\.aidd\/.*\.json|(?:README|CHANGELOG|AGENTS)\.md)$/i;

// A spec clause that names a live check owes one, whatever its files are (Roger on #19037).
const liveCriterion =
	/\b(?:browser|rendered|runtime|end-to-end|e2e|screenshot|agent-browser|live (?:ui|page|site|run|check|verification|journey|server|app))\b/i;

/**
 * Whether the selected record can owe live verification. The record decides, not the agent's
 * wording: rollshift 05025fa (2026-10-22), a statically verified correction to .aidd/project.md,
 * was parked because its final line repeated the run's note that live UI verification was blocked,
 * and exempting by phrasing leaked real admissions on the same line (Morticia on 5e5d08e). It owes
 * none only when every affected file is documentation and no spec clause names a live check; a
 * record with no affectedFiles, or one that is gone, still owes it. Both the copy the run selected
 * and the copy on disk afterwards are read, and either one owing wins, because the agent can edit
 * its own record mid-run: trimming affectedFiles or rewording the spec earns nothing (Morticia on
 * c3dfb77).
 * @param store The metadata store.
 * @param featureId The record the run selected.
 * @param selected The run's selected work, whose data is the record as it was selected.
 * @returns False only when neither copy gives a reason to owe a live check.
 */
export async function recordOwesLiveVerification(
	store: AiddStore,
	featureId: string,
	selected: SelectedWork | undefined,
): Promise<boolean> {
	// No selection copy means nothing to compare, not a record that owes; the disk copy decides.
	if (selected?.kind === 'feature' && featureOwesLiveVerification(selected.data)) return true;
	return featureOwesLiveVerification(await readFeatureIfPresent(store, featureId));
}

function featureOwesLiveVerification(feature: unknown): boolean {
	const record = (feature ?? {}) as { affectedFiles?: unknown; spec?: unknown };
	const files = record.affectedFiles;
	if (!Array.isArray(files) || files.length === 0) return true;
	if (liveCriterion.test(typeof record.spec === 'string' ? record.spec : '')) return true;
	return !files.every((file) => typeof file === 'string' && isDocumentationFile(file));
}

// A ".." segment can walk out of .aidd/ or docs/ (".aidd/../src/page.md"), so it never counts.
function isDocumentationFile(file: string): boolean {
	const path = file.replace(/\\/g, '/');
	return !path.split('/').includes('..') && documentationFile.test(path);
}

/**
 * Scan the agent's own prose (assistant_text events only — never tool output or raw logs) for an
 * admission that the feature's live verification was blocked or skipped. Returns the matched
 * phrase plus its containing line as evidence, or undefined when the response makes no such
 * admission.
 *
 * Only the trailing assistant-only segment — prose after the final tool event — counts. An
 * admission followed by further tool work is a mid-run status the agent then acted on (fixed
 * the blocker, ran the verification); parking on it would reject genuinely verified work.
 * An admission with no tool work after it is the agent's final word on what never happened.
 *
 * Words the agent quotes are no admission (own-words.ts); the excerpt keeps them.
 */
export function detectBlockedVerificationAdmission(
	events: AgentEvent[],
): BlockedVerificationAdmission | undefined {
	let lastToolIndex = -1;
	for (let i = events.length - 1; i >= 0; i--) {
		const type = events[i]?.type;
		if (type === 'tool_call' || type === 'tool_result') {
			lastToolIndex = i;
			break;
		}
	}
	for (const event of events.slice(lastToolIndex + 1)) {
		if (event.type !== 'assistant_text') continue;
		for (const text of agentTexts(event.chunk)) {
			const admission = admissionIn(text);
			if (admission) return admission;
		}
	}
	return undefined;
}

function admissionIn({ own, written }: AgentText): BlockedVerificationAdmission | undefined {
	const writtenLines = written.split('\n');
	for (const [index, line] of own.split('\n').entries()) {
		const match = admitsSkippedVerification(line);
		if (!match) continue;
		const excerpt = (writtenLines[index] ?? '').trim().replace(/\s+/g, ' ').slice(0, 500);
		return { excerpt, phrase: match[0] };
	}
	return undefined;
}

/**
 * Route a completed/passes:true claim whose response admitted blocked live verification to
 * blocked instead: "could not verify" is "not done", not "done with a caveat". The
 * admission is persisted as the feature's blockingContext so the decision queue (and the next
 * run's agent) sees exactly which verification never happened.
 *
 * Returns whether the park actually happened. It cannot when the record was deleted mid-iteration
 * by a concurrent run — there is nothing left to park — and the caller must report that rather
 * than claim a park that never landed.
 */
export async function parkBlockedVerificationFeature(
	store: AiddStore,
	featureId: string,
	admission: BlockedVerificationAdmission,
): Promise<boolean> {
	const feature = await readFeatureIfPresent(store, featureId);
	if (feature === undefined) return false;
	const parkedAt = new Date().toISOString();
	await store.writeFeature({
		...feature,
		blockingContext: {
			commands: [],
			// Waits for a person: a green run later does not return it (gate-park-return.ts).
			kind: 'blocked-verification',
			outcomeStatus: 'verification_blocked_claimed_complete',
			outputExcerpt: admission.excerpt,
			parkedAt,
			reason: 'verification_blocked_claimed_complete',
			waitsOn: parkWaitsOn('blocked-verification'),
		},
		passes: false,
		status: 'blocked',
		updatedAt: parkedAt,
	});
	return true;
}

/** The declared reason as it goes into the run summary, which the run outcome scans for marker
 * tokens: bounded, one line, and with no colon, so a reason cannot spell a marker. */
export function parkReasonForSummary(reason: unknown): string {
	return String(reason).replace(/\s+/g, ' ').replaceAll(':', ' -').trim().slice(0, 200);
}

function namesAParkWithAReason(result: AgentRunResult, featureId: string): boolean {
	const marker = result.structuredResult;
	if (marker?.featureId !== featureId || marker.status !== 'parked') return false;
	return typeof marker.reason === 'string' && marker.reason.trim() !== '';
}

/**
 * The park a record's own spec requires: it must hold its status until an external condition is met,
 * so it cannot move to a parked status. The agent declares this with a parked marker and a reason.
 *
 * It has to be declared. An unchanged status looks the same as an agent that did nothing, the spec's
 * wording is too varied to match (across every spec in D:\applications the real holds missed and the
 * only matches described other records), and any assistant text would pass for a reason.
 *
 * The record cannot be completed, and the iteration cannot have committed: work that landed is not a
 * park, whatever the marker says.
 */
export async function isDeclaredPark(
	store: AiddStore,
	featureId: string,
	result: AgentRunResult,
): Promise<boolean> {
	if ((result.commitsMade ?? 0) > 0 || !namesAParkWithAReason(result, featureId)) return false;
	const feature = await readFeatureIfPresent(store, featureId);
	return feature !== undefined && feature.status !== 'completed' && feature.passes !== true;
}
