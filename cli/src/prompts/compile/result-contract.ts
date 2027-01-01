import type { AuditApplicabilityRule } from 'aidd-shared/metadata/audit-freshness/not-applicable';
import type { PromptPlan } from 'aidd-shared/plan/types';

import { LOOK_LIST_SKILL } from 'aidd-shared/runs/look-list';

import { lookListContract } from './look-list-contract.ts';
import { commitsNothing } from './no-commit.ts';
import { stringVariable } from './shared.ts';

const liveVerificationGate = `Live-verification gate: when the selected feature's acceptance criteria call for runtime or live verification (drive the flow in the browser, hit the endpoint, render the page), "could not verify" means NOT done. If that verification is blocked or impossible — environment wedged, server unreachable, browser unavailable — do not report status completed with passes true; unit tests plus stated intent do not satisfy a criterion that requires driving the runtime surface. Instead set the feature to "blocked" with "passes": false, record the blockage and the exact manual verification steps in /.aidd/CHANGELOG.md, and report the blocker. Use "waiting_approval" only when a person has to decide something. aidd rejects a completed/passes:true result whose own response admits its live verification was blocked or skipped, and parks the feature as blocked.`;

// A score in a measurement audit is a claim about something that was measured, not a judgement,
// so the result carries the instrument that produced it. aidd enforces this after the run: an
// unbacked score is rewritten in the persisted report, which is why the prompt states the
// consequence rather than merely asking.
const measurementContract = `MEASUREMENT CONTRACT — a PERFORMANCE, LIGHTHOUSE, or BUILD_OUTPUT report must declare what produced its numbers:
- Add an \`instruments\` array alongside \`reportMarkdown\`: \`"instruments":[{"name":"check:critical-path","kind":"script","target":"frontend/dist","evidence":"logs/critical-path.json (mtime 2026-07-20T03:11:02Z)","measured":"entry + modulepreload brotli bytes; build=preview","verified":true}]\`
- \`kind\` is \`script\`, \`artifact\`, or \`probe\`. \`target\` is what was measured. \`evidence\` is the artifact path plus its mtime or hash, or the request/response you captured. \`measured\` states what the number actually represents — which build, which server, which percentile. \`verified\` is true only when the instrument really ran in this session.
- aidd validates this declaration's shape and recognized \`kind\`; it does not run or authenticate the instrument on your behalf. Phase 0 remains your evidence-verification responsibility, so never set \`verified\` from an assumption, stale artifact, or unchecked path.
- An entry missing any of those fields, or whose \`verified\` is not true, does not count. If one of these audits states a numeric score (\`**Overall Score:** 84/100\`) and no declared instrument counts, aidd rewrites every score in that report to \`SKIPPED / data-unavailable\` and appends a withheld-score section naming the rejected instruments. Measure first, or write the score as \`N/A\` yourself.
`;

// Appended to every mode's result contract. A long run can end with the model emitting a
// marker-shaped placeholder (`AIDD_RESULT: { … }`) instead of the real payload: the marker
// brace-balances but is not valid JSON, so it parses to nothing and the whole run is discarded
// as "no AIDD_RESULT emitted". State the rule explicitly so the marker is either the complete
// object or absent — never an abbreviation.
const antiPlaceholderClause = `\nAnti-placeholder rule: the AIDD_RESULT value must be the COMPLETE, valid JSON object with the real contents for this run. Never substitute a placeholder, shorthand, or abbreviation where the JSON belongs — not \`{ ... }\`, \`{ … }\`, an ellipsis, or a prose summary. The marker is parsed as brace-balanced JSON, so a placeholder body fails to parse and discards the entire run's work. If the payload is large, emit it in full anyway; if you cannot emit valid JSON, omit the marker entirely rather than emit a malformed one.`;

const notApplicableLasts: Record<AuditApplicabilityRule, string> = {
	codebase: 'until the code has changed enough, or the answer is old enough, to ask again',
	proposal: 'until a launch asks for this audit by name',
};

// Only a conditional audit is told about this answer. Any other would be offered a way to skip its
// work, and aidd rejects the answer from it.
function notApplicableContract(
	auditName: string,
	rule: AuditApplicabilityRule | undefined,
): string {
	if (rule === undefined) return '';
	return `NOT-APPLICABLE — this audit is conditional. When its Applicability section says that it does not apply to this run, answer with this result. Do not use COULD-NOT-RUN for that: nothing is missing or broken, there is only nothing for this audit to examine.

\`\`\`text
AIDD_RESULT: {"auditName":"${auditName}","auditStatus":"not_applicable","notApplicableReason":"Which condition of the Applicability section is not met, and what you checked to know it.","auditFindings":[]}
\`\`\`

\`notApplicableReason\` is required, and \`auditFindings\` must be empty. aidd records the audit as not applicable with that reason and does not select it again ${notApplicableLasts[rule]}. When the audit does apply but a check it requires cannot run, use COULD-NOT-RUN.

`;
}

// One agent session audits one thing, so there is one audit contract: a single result object
// that names its audit. The name is required so a recovered or misrouted result can never be
// attributed to an audit the session was not given.
function compileAuditResultContract(
	auditName: string,
	rule: AuditApplicabilityRule | undefined,
): string {
	return `## aidd RESULT CONTRACT

After completing the audit, include exactly one final result marker in your assistant response (an audit blocked on a check it requires ends with the COULD-NOT-RUN result below instead):

\`\`\`text
AIDD_RESULT: {"auditName":"${auditName}","auditFindings":[{"title":"Brief issue title","description":"Verified: path:line - evidence","spec":"Concrete remediation steps","severity":"High","affectedFiles":["path/to/file.ts"]}],"reportMarkdown":"# ${auditName} Audit Report\\n\\nSummary..."}
\`\`\`

This session covers exactly one audit. \`auditName\` is required and must be exactly \`${auditName}\`; a result naming any other audit is rejected. Only include verified findings. Do not include speculative, stale, duplicate, or unverifiable findings. Severity must be one of Critical, High, Medium, or Low.

EVIDENCE CONTRACT — a completed audit's result must prove the audit actually ran (a COULD-NOT-RUN result needs no \`noFindingsJustification\` or \`reportMarkdown\`):
- If \`auditFindings\` is non-empty, each finding's \`description\` must carry a \`Verified:\` line citing a \`path:line\`, a scoped search and its result, or a measured artifact and its value (\`measured src/lib/archive-lock.ts at 297 lines\`), per the audit workflow verification gate. Size, count, and duration findings have no single line to point at — use the measurement form for those rather than inventing a line number.
- If \`auditFindings\` is empty, the result MUST include a \`noFindingsJustification\` string of at least one full sentence naming the specific files, globs, or commands you inspected for this audit **and what came back** — a named scope with no stated result reads as an assertion, not evidence. For example: \`"noFindingsJustification":"Inspected backend/src/routes/*.ts and frontend/src/pages/* with rg for unreferenced exports; every match is registered in create-api-app.ts or routes.tsx, so nothing qualified."\` Boilerplate such as "no issues", "looks clean", or "code is fine" is not acceptable — cite concrete, audit-specific evidence.
- A result returning empty \`auditFindings\` without genuine justification is rejected and the audit remains pending — no report from it is persisted, so it cannot count as fresh audit evidence. Do the investigation before reporting zero.
- aidd validates every finding entry's shape. An entry that is not an object, or lacks a title, spec, recognized severity, or at least one affected file, causes the ENTIRE report to be rejected and the audit to remain pending for retry. Its \`Verified:\` evidence must be non-empty and cite a \`path:line\`, a scoped grep/search result, or a measured artifact and its value. No findings or report from a rejected result are persisted.

COULD-NOT-RUN — when the audit cannot be performed at all, or cannot be finished because a check it requires cannot run, even after other checks have run (for example: no Lighthouse artifact exists and none can be produced; a check the audit requires must test an app address that does not respond; a required fixture could not be written; the audit definition is missing), declare that in the result instead of returning an ordinary result whose report says SKIPPED or INCOMPLETE:

\`\`\`text
AIDD_RESULT: {"auditName":"${auditName}","auditStatus":"unavailable","unavailableReason":"No Lighthouse artifact exists under logs/ and no browser is installed to produce one.","auditFindings":[]}
\`\`\`

\`unavailableReason\` is required and must say concretely what was missing: for a blocked check, name the check and why it could not run. \`auditFindings\` is normally empty. The one finding that belongs in a could-not-run result is the missing instrument itself, and only when that is a defect of this project: a project that should be measurable has no way to produce the measurement. File it as a High finding under the evidence contract above and aidd keeps it. When the target simply has nothing for this audit to measure, file nothing. A \`reportMarkdown\` is optional here; if you include one it records what you attempted and carries no score, issue counts, or recommendations. aidd records the audit as could-not-run with that reason, does not retry it in this run, and leaves it stale so a later run performs it. Use this only when the audit genuinely cannot run — never to skip an audit that can be performed, and never fabricate findings or an empty report to satisfy the contract.

${notApplicableContract(auditName, rule)}This is an unattended run. Do not ask interactive questions.

${measurementContract}`;
}

/**
 * The closing section that tells an agent how to report its result.
 * @param plan The prompt plan.
 * @param auditRule In audit mode, the rule that makes the audit conditional, if it has one.
 * @returns The section, or an empty string for a mode without one.
 */
export function compileResultContract(
	plan: PromptPlan,
	auditRule?: AuditApplicabilityRule,
): string {
	const modeContract = compileModeResultContract(plan, auditRule);
	return modeContract === '' ? '' : `${modeContract}${antiPlaceholderClause}`;
}

// A person answers this on the session's page, often without having seen the code.
const questionContract = `When you stop because a person has to decide something, also put the question on a line of its own:

\`\`\`text
AIDD_QUESTION: {"question":"<one question>","choices":["<short answer>","<short answer>"]}
\`\`\`

Ask one thing, in plain words for somebody who has not seen the code: what has to be decided, and what follows from each answer. Give two to four choices of at most 80 characters, the one you recommend first. Leave \`choices\` out when no short answer fits. aidd shows the question to that person, who picks a choice or writes an answer.`;

// What a directive that may write does with its changes before it reports success.
function mutationClosing(plan: PromptPlan): string {
	if (commitsNothing(plan))
		return "Before emitting the success marker, document your work in /.aidd/CHANGELOG.md, leave your edits uncommitted in the working tree, and list each documentation and changelog path among them in your report. Edits left there for the project's lead are not unresolved work.";
	return 'Before emitting the success marker, document your work in /.aidd/CHANGELOG.md and commit every non-ignored change, per the completion steps above. A project directory that is not inside a Git repository has nothing to commit, and that skipped commit is not unresolved work.';
}

function compileModeResultContract(plan: PromptPlan, auditRule?: AuditApplicabilityRule): string {
	// Blueprint phases have no selected feature and their completion is detection-based
	// (processResult re-runs detectInitialPhase and ignores completion markers), so the
	// coding feature contract would demand an AIDD_RESULT for a `<selected-feature-id>`
	// that does not exist — contradicting the phase prompt's "do not implement features".
	if (plan.phase === 'initializer' || plan.phase === 'onboarding') return '';
	if (plan.mode === 'coding') {
		const selectedFeatureId =
			stringVariable(plan, 'selectedFeatureId') ?? '<selected-feature-id>';
		return `## aidd RESULT CONTRACT

When the selected feature is fully implemented and verified, include exactly one final result marker in your assistant response:

\`\`\`text
AIDD_RESULT: {"featureId":"${selectedFeatureId}","status":"completed","passes":true}
\`\`\`

Only emit this marker after validation succeeds. Do not emit it for partial work, blocked work, or unverified changes. The feature id must exactly match the selected feature directory/id.

${liveVerificationGate}

Scope guard: complete only the selected feature for this iteration. Do not pick up, implement, mark complete, or commit another incomplete feature in the same run, even if you notice adjacent backlog items while working. If another feature must be handled first, report the blocker instead of completing extra feature metadata.

This is an unattended run. Do not ask interactive questions. If user input or a dirty working tree blocks progress, report that blocker in the normal response and do not emit AIDD_RESULT.

${questionContract}

Never finish your response while a verification command is still running in the background — ending the turn kills it and fails the iteration. All quality gates must run as foreground blocking commands before you emit AIDD_RESULT.

If the selected feature is an audit finding or remediation item, its feature.json must include a short non-empty notes resolution describing how it was resolved before status is completed with passes true.

Before emitting this marker, commit every non-ignored code/configuration change. Update and validate the changelog and selected feature file on disk, but commit them only when Git already tracks them. Never force-add ignored \`.aidd/\` metadata; ignored metadata may remain local and does not block AIDD_RESULT when no source changes are left uncommitted. AIDD_RESULT is not a request for aidd to update feature metadata after the run.
`;
	}
	if (plan.mode === 'todo') {
		return `## aidd RESULT CONTRACT

When the selected TODO item is fully completed and verified, include exactly one final result marker in your assistant response:

\`\`\`text
AIDD_RESULT: {"todoCompleted":true}
\`\`\`

Only emit this marker after the requested TODO work is complete. Do not emit it for partial or blocked work.
`;
	}
	if (plan.mode === 'audit') {
		return compileAuditResultContract(
			stringVariable(plan, 'auditName') ?? 'AUDIT_NAME',
			auditRule,
		);
	}
	if (plan.mode === 'interview') {
		return `## aidd RESULT CONTRACT

After writing the interview response file, include exactly one final result marker in your assistant response:

\`\`\`text
AIDD_RESULT: {"responseMarkdown":"# Question N: Title\\n\\n## Question\\n\\n...\\n\\n## Response\\n\\n..."}
\`\`\`

The responseMarkdown value must be the complete Markdown content for the response file.
`;
	}
	if (plan.mode === 'director') {
		return `## aidd RESULT CONTRACT

The director output file you wrote is the single source of truth — aidd reads the suggestions from that file, not from this marker. After writing the file, include exactly one final result marker to signal completion:

\`\`\`text
AIDD_RESULT: {"directorOutputWritten":true}
\`\`\`

Do NOT restate the suggestions or fleet summary in this marker; put the complete output in the file only. Emit the marker exactly once, after the file is written.
`;
	}
	if (plan.mode === 'directive') {
		// A directive run's deliverable is its response (a review/answer) or its committed changes,
		// not a feature marker — so directive mode had no result contract at all. Read-only
		// directives are then structurally unable to signal success: forbidden to commit or write
		// .aidd artifacts, and never told to emit a marker, they land on missing_aidd_result / exit
		// 73 even when the review completed correctly. This lightweight marker is that missing
		// completion signal; aidd only checks it was emitted, so the body is a fixed flag.
		const readonly = plan.customDirectiveReadonly === true;
		if (readonly && plan.skillId === LOOK_LIST_SKILL) return lookListContract;
		const closing = readonly
			? 'This is a read-only directive: the findings or answer in your response ARE the deliverable. Do not commit, write files, or otherwise alter the repository. Emit the success marker only after delivering the full requested review or answer.'
			: mutationClosing(plan);
		// A review-only skill run may not write into the project, so it could leave its report
		// nowhere but the transcript. It hands the report back in the marker and aidd saves it, the
		// way an audit's reportMarkdown is saved.
		const savedReport = readonly && plan.skillId !== undefined;
		const successMarker = savedReport
			? '{"directiveCompleted":true,"reportMarkdown":"<the complete report, as one JSON string>"}'
			: '{"directiveCompleted":true}';
		const reportNote = savedReport
			? `\n\nPut the complete report in \`reportMarkdown\` as Markdown: everything a reader needs, not a pointer to your response. aidd saves it to \`/.aidd/reports/${plan.skillId}-<date>.md\`; do not write that file or any other yourself.`
			: '';
		return `## aidd RESULT CONTRACT

When you have fully carried out the directive, include exactly one final result marker in your assistant response:

\`\`\`text
AIDD_RESULT: ${successMarker}
\`\`\`${reportNote}

Emit this success marker exactly once, at the very end, and only after every required deliverable and applicable check is complete. A delivered review, a delivered answer, or a completed set of changes all count. A clean "nothing to change / already correct / nothing to review" conclusion is itself a complete result. An applicable documented fallback can satisfy its stated scope; disclose its source and omissions and never claim the upstream workflow ran.

For partial or blocked work, report what remains and emit this result instead:

\`\`\`text
AIDD_RESULT: {"directiveCompleted":false,"reason":"<exact unresolved requirement>"}
\`\`\`

Add \`"needsPerson":true\` to that result only when what remains is an owner decision or work only a person can do, so running the directive again without a person would stop in the same place. Leave it out for anything a later run could finish on its own.

${questionContract}

Never emit directiveCompleted:true with unresolved required work. Missing contracts, invocation restrictions without an applicable scoped replacement, and unverified required checks are blockers. Files, timestamps, or commits alone cannot substitute for this completion result. ${closing}`;
	}
	return '';
}
