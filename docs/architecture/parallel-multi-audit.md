# Multi-Audit Runs

aidd gives each agent session one audit. A run asked for several audits works through them in
order, with a separate session for each.

## CLI Behavior

Audit agents execute in a fresh worktree at the project's committed HEAD by default, with seeded
`.aidd/` context. The live checkout's uncommitted source is not part of that snapshot. aidd persists
accepted `AIDD_RESULT` reports, finding features, finding-ledger events and roadmap changes into the
live project's `.aidd/`; it never merges an audit checkout or copies agent-written metadata back.
At the end, tracked differences against the starting pin produce an audit integrity violation
naming the paths (exit 76), and the checkout is removed.
Inspection failures retain the checkout and fail the run. Iteration evidence is already written
to the canonical store; completion and rollback never import agent-written iteration files.

`--audit-live-tree` explicitly disables isolation and warns at startup and in the run summary.
Without that opt-out, a project without a committed Git HEAD cannot run an audit. A worktree
separates ordinary relative writes; external CLI and shell processes retain their account's host
permissions. See [What aidd can modify](../reference/what-aidd-modifies.md#git).

Before starting the audit agent, aidd installs dependencies once in that run's disposable checkout
when it has a root `package.json` and committed text `bun.lock`. It uses the installed Bun executable
with `install --frozen-lockfile --backend=copyfile`, including development dependencies. An owned
temporary config preserves project settings while disabling production-only installation; tracked
configuration is unchanged. Copying prevents audit edits in `node_modules` from changing shared-cache
package files through hardlinks. Local file, link and workspace references escaping the checkout are
refused, including symlink resolutions. Projects without a root JS manifest skip this step; unsupported
or missing locks and conflicting package-manager declarations stop setup before any provider starts.

Setup runs normal declared lifecycle scripts with the account's permissions. Bun's download cache
and, for Summon, the Electron installer cache are expected host writes; the checkout is not a host
sandbox. It never reuses the live dependency tree, changes the lock or falls back to a live install.
Lifecycle scripts can also affect shared Git metadata, such as a project's hook setup; review those
declared script effects when authorizing the audit. The working directory does not confine them.
Setup fingerprints local Git configuration, effective hooks and common-directory hooks before and after
installation, without retaining config values. Hook symlinks are fingerprinted without reading their
targets. A change stops before the provider and is recorded as
an integrity violation; it is not automatically reverted or attributed solely to the installer.
Refs, packed refs, info files and other worktree administration data are outside these fingerprints.
Canonical `.aidd/reports/audit-setup/` records command, cwd, timestamps, actual exit and scrubbed output.
Setup and execution share one configured run deadline, starting before worktree creation; setup consumes
the execution budget rather than restarting it. Git inspection shares that deadline and is bounded by
output and hook-tree size limits. Stop files also apply to setup. Failed installs, tracked edits or unconfirmed
child cleanup stop before the agent; unconfirmed cleanup retains the checkout, including against the
web orphan sweeper. No build output or live database is otherwise copied from the live project.

An install does not establish every measurement prerequisite or permission. Use matching retained
evidence or disclose missing capabilities and source-only coverage; do not treat a missing checkout
tool as a product defect, switch to the live tree or start an unapproved measurement.

An explicit multi-audit run takes the named audits in the order given. Existing reports do not
suppress an explicit `--audit` request, so this form is suitable for refreshing named audits:

```bash
bun run start -- --project-dir . --audit SECURITY,DEAD_CODE
```

`--audit-all` discovers every non-reference audit definition under the aidd install root's
`audits/`, drops the ones that do not apply to the project's assurance profile, ranks the rest by
change potential, and runs each audit whose report is missing or stale, highest-ranked first:

```bash
bun run start -- --project-dir . --audit-all
```

Within one run an audit is settled once, in one of four ways, and is not selected again:

- **Done**: its report was accepted and persisted.
- **Could not run**: the agent reported that the audit cannot be performed. The reason is
  recorded and the audit stays stale, so a later run attempts it again.
- **Not applicable**: the audit is conditional and does not apply to the project. The reason is
  recorded, and the audit does not count as stale.
- **Given up on**: its session failed twice in the run. The run then carries on with the next
  audit.

### What counts as a failed attempt

A failed attempt is an audit-specific session failure: the agent exited non-zero, the
provider returned an error, the backend went idle, no structured result came back, or the report
was rejected by validation. Each one counts once against the audit the session held. After the
first, the same audit is selected again; after the second, the audit is given up on and the run
moves to the next one.

Some failures are not the audit's and are never counted as attempts, so no audit is given up on
because of them. They end the run, or are handled by the gate that already owns them. Whose
failure it was is decided before anything is counted: an audit whose first session failed on its
own account and whose second hit a refused credential has one failed attempt, not two, and the run
that ends there reports it as still pending.

| Session outcome                                                                                  | Counted as an attempt | What the run does                                                    |
| ------------------------------------------------------------------------------------------------ | --------------------- | -------------------------------------------------------------------- |
| Agent exit 1, or any exit code aidd does not name below 128                                      | yes                   | continues with the next selection                                    |
| Provider error (72) with no sign of a backend-wide cause                                         | yes                   | continues; a transient one is first retried under the timeout policy |
| No structured result or no report (73)                                                           | yes                   | continues with the next selection                                    |
| Report rejected by validation (exit 0)                                                           | yes                   | continues with the next selection                                    |
| Idle timeout (71)                                                                                | yes                   | follows the timeout policy: retried up to its limit, otherwise ends  |
| Provider error (72) naming credentials, quota or credit, or a backend that cannot start          | no                    | ends                                                                 |
| Stop requested                                                                                   | no                    | ends as stopped                                                      |
| Aborted or interrupted (124), or an exit code of 128 and above                                   | no                    | ends, unless the abort tolerance allows another try                  |
| Rate limited (74)                                                                                | no                    | waits and retries the same audit, or ends when the wait is too long  |
| Flailing guard (75)                                                                              | no                    | nudges once, then ends                                               |
| Write allowlist violation (76), validation gate (7), merge parked (77), consolidation guard (79) | no                    | ends                                                                 |
| Provider flagged the content (78), no assistant output (70)                                      | no                    | ends                                                                 |
| Wall-clock budget, iteration limit                                                               | not applicable        | ends                                                                 |

The timeout policy still bounds a backend that has stopped answering: consecutive idle timeouts
and transient provider errors end the run at the configured retry limit, whichever audits they
fell on.

### What counts as a failure of the backend as a whole

One classifier decides it, and both audit mode (before it counts an attempt) and the run loop
(before it carries on past a failure) ask that same classifier. A failed session is backend-wide
when any of these holds:

- the backend process could not be started at all;
- the provider error reads as a rate limit or an exhausted usage limit;
- the provider error names a refused or missing credential: HTTP 401, 402 or 403, `unauthorized`,
  `authentication_error`, `authentication failed` or `required`, `failed to authenticate`, not
  logged in or a request to log in, or an API key, credential or token that is invalid, missing,
  expired or revoked;
- the provider error names exhausted quota or credit: insufficient quota, credits, balance or
  funds, `credit balance`, or `payment required`;
- the provider error says the backend CLI could not be launched: `spawn <program> ENOENT` or
  `EACCES`, `command not found`, `not recognized as an internal or external command`, or
  `failed to spawn`, `launch` or `start`.

The wording is deliberately narrow. A bare mention of authentication, billing, or a missing file
is not on the list, because the project being audited has authentication code, billing code, and
missing files of its own, and an agent's error text can quote any of them.

### Consecutive failed sessions

A backend failure worded in a way the classifier does not know looks like an ordinary failed
session, and on its own would cost every remaining audit two sessions. A count catches it instead.
The run tracks the sessions that failed in a row without returning a result. Any session that
returns a result resets the count to zero: an audit done, an audit that could not run or does not
apply, or a report rejected by validation, since in each case the backend answered. When four sessions in a row have
failed and they were not all the same audit, the run stops.

Four is every attempt at two audits. One audit failing both of its attempts is that audit's own
problem and is given up on in the ordinary way; it never stops the run by itself. A second audit
doing the same straight afterwards points at the backend.

A run stopped this way selects nothing further. The audits it had not reached stay pending: they
are not given up on, and `remainingAudits` lists them.

### How the run ends

A run that settled every audit as done, could not run or not applicable ends as `completed`. Audits
that could not run or do not apply do not fail the run, and the summary names them.

A run that gave up on at least one audit did not do what it was asked and does not end as
`completed`. If at least one audit was done, it ends as `partial_success_blocked` with exit code 0,
which the panel shows as a partial success. If none was done, it ends as `exit_error` with exit
code 1. The summary names the audits it gave up on in both cases.

A run stopped by consecutive failed sessions always ends as `exit_error` with exit code 1, even
when an audit was done first. The rest of its worklist was never attempted, and a dead backend
recognized by its error text already ends non-zero, so the same condition recognized by count
must not read as a success to a pipeline that only looks at the exit code. Its summary says so in
plain words:

```text
audit run stopped: 0 of 3 audit(s) done, 0 finding(s) (0 new); gave up after 2 failed attempts: SECURITY, DEAD_CODE; 1 remain; stopped because 4 audit sessions in a row failed across different audits; the backend is the likely cause
```

## Agent Contract

The audit prompt carries exactly one audit definition. The final result marker is a single object
that names its audit:

```text
AIDD_RESULT: {"auditName":"SECURITY","auditFindings":[{"title":"Brief issue title","description":"Verified: path/to/file.ts:42 - evidence","spec":"Concrete remediation steps","severity":"High","affectedFiles":["path/to/file.ts"]}],"reportMarkdown":"# SECURITY Audit Report\n\nSummary..."}
```

`auditName` must be the audit the session was given; a result naming any other audit is rejected.
A result with an empty `auditFindings` array must carry a concrete `noFindingsJustification`; a
result that omits it, or whose findings lack a title, spec, `Verified:` description line,
recognized severity, or at least one affected file, is rejected whole and the audit stays pending.

An agent that cannot perform the audit declares that in the result instead of returning an
ordinary result whose report says SKIPPED or INCOMPLETE:

```text
AIDD_RESULT: {"auditName":"LIGHTHOUSE","auditStatus":"unavailable","unavailableReason":"No Lighthouse artifact exists under logs/ and no browser is installed to produce one.","auditFindings":[]}
```

`unavailableReason` is required. `auditFindings` is normally empty, with one exception: when the
missing instrument is itself a defect of the project (a project that should be measurable has no
way to produce the measurement), the agent may file that as a finding in the same result, and aidd
keeps it. A target that simply has nothing for the audit to measure gets no finding; such a target
should not have the audit applied at all, which the project profile or an audit override settles.
The audit definitions and the result contract state this same rule.

Two other results are treated as could not run, whatever `auditStatus` says. One is a measurement
audit (PERFORMANCE, LIGHTHOUSE, BUILD_OUTPUT) whose numeric score had to be withheld because no
instrument backed it. The other is a report whose own status line reads
`**Status:** SKIPPED / data-unavailable`. Only that status line counts: a measured report that
uses the same phrase for one sub-metric it could not collect is still real evidence.

aidd writes one `.aidd/audit-reports/<AUDIT>-YYYY-MM-DD.md` report per audit and creates audit
finding feature files with the audit's name as `auditSource`. A could-not-run report begins with
the marker `<!-- aidd:audit-unavailable -->` and the reason. It is kept for the record but is not
audit evidence: neither `--audit-all` selection nor any panel view counts it as a fresh report.
Readers look for the marker only on the leading lines of the file, where the writer puts it, so a
real report that quotes the marker text in its body is still counted.

Reports are one file per audit per day, so a second result on the same day replaces the first.
A could-not-run result is the exception: when a real report for the audit was already written
that day, the real report is left untouched and no could-not-run report is written. The audit is
still listed as could not run for that run, and the summary says the existing report was kept.

### An audit that does not apply

Some audits are conditional: FEASIBILITY needs a proposal awaiting a decision, AI a project that
calls a language model itself, CONVEX a Convex app, MOBILE a mobile app, and UI_PARITY a configured
reference. Such an audit declares its rule in the `applicability` field of
its definition's frontmatter, and only then does its prompt offer this third result:

```text
AIDD_RESULT: {"auditName":"FEASIBILITY","auditStatus":"not_applicable","notApplicableReason":"The launch named no proposal, and none awaits a decision.","auditFindings":[]}
```

`notApplicableReason` is required and `auditFindings` must be empty. aidd reads the rule from its own
catalog, never from the project, and rejects the answer from an audit without one, as it rejects any
other invalid report. A result that says the audit was skipped or could not run stays could not run,
whatever else it says.

The report begins with `<!-- aidd:audit-not-applicable RULE -->` and the reason. The audit then counts
as neither fresh, stale nor missing: the panel shows "not applicable" and leaves it out of the
coverage. How long the answer stands depends on the rule:

| `applicability` | The audit is selected again by `--audit-all`                               |
| --------------- | -------------------------------------------------------------------------- |
| `proposal`      | never; a launch that names the audit (`--audit FEASIBILITY`) runs it       |
| `codebase`      | when the report goes stale, by age or code churn, as any other report does |

As with could not run, a real report from the same day is kept and never replaced.

## Run Record and Iteration Metadata

The run's driver names every audit on the run's worklist, not only the audit of its last session.
The run record also carries a finding count per audit, and that list names only the audits the run
performed: an audit it gave up on, that could not run or that does not apply, is on the driver and not on the counts.
Audit scoring credits a run only to audits listed in those counts. An audit the run did not
perform is therefore not scored as having found nothing.

Every iteration summary starts with a line for the audit just processed and carries a run-level
line, so the final summary describes the whole run:

```text
audit run so far: 3 of 30 audit(s) done, 7 finding(s) (5 new); could not run: LIGHTHOUSE; gave up after 2 failed attempts: DEAD_CODE; 25 remain
```

Each audit iteration records, for the audit it held:

- `auditName`
- `completedAudits`
- `missingAudits` (the audit, when the session left it unsettled)
- `failedAttempt` (which failed attempt at the audit this was, when one was counted)
- `invalidAuditReports`
- `perAuditFindingTotals`
- `perAuditFindingsCreated`
- `perAuditReportPaths`

and, for the run so far:

- `requestedAudits`
- `remainingAudits`
- `notApplicableAudits`
- `unavailableAudits`
- `abandonedAudits`
