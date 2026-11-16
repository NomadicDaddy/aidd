---
name: purpose-gap-review
description: Review an application's intended purpose against its actual implementation to identify missing features, incomplete workflows, operational gaps, and stale specifications. Use when asked what an app is missing, whether it fulfils its purpose, or for a product-completeness or purpose-to-implementation gap review. Read-only by default; distinguish requirements from suggestions and explicit non-goals.
metadata:
    aidd-category: runtime
---

# Purpose-to-Implementation Gap Review

Compare what an application is meant to accomplish with what users can actually do and rely on.
Assess product completeness, not just code correctness. Keep the review proportionate to the app.

## Usage

```text
purpose-gap-review <application name or repository path> [milestone or workflow scope]
```

- `<application name or repository path>` → the application to review.
- `[milestone or workflow scope]` → optionally narrow the review to one milestone or workflow.

## Invocation and boundaries

Resolve the target from the current workspace or project registry. Ask only when multiple
plausible targets or unresolved intent would materially change the review; continue independent
inspection while awaiting clarification.

Default to read-only. Do not implement fixes, edit specifications, create feature records, change
roadmaps, install dependencies, commit, deploy, or message project owners merely to complete this
review. Return findings in the conversation unless the user requests a saved report. Preserve
unrelated working changes. Do not read credentials or raw sensitive production records.

## 1. Establish intended purpose

Read applicable project instructions and inspect current repository state. Locate the README,
design, specifications, domain model, roadmap, feature records, changelog, and recorded decisions.
Use `.aidd` artifacts where available; do not require them.

Write a short working statement of:

- Intended users, their goals, and the decisions or tasks the app supports.
- Current release scope versus the broader planned product.
- Explicit non-goals, deferred ideas, dependencies, and important constraints.

Resolve contradictions using decision provenance and scope, not document age alone. A later
explicit user decision can supersede an earlier design. Generated interview answers, inferred
specifications, feature completion labels, and old deployment notes are claims to verify, not
independent proof of intent or behavior. Label unresolved intent as uncertain rather than inventing
a requirement. Do not count a deliberately dropped feature as missing.

## 2. Trace implementation end to end

Build a compact capability inventory and follow representative user workflows through their real
entry points, consumers, services, storage, and outputs. Check registration and reachability: a
module, endpoint, parser, component, or test fixture alone does not establish a usable feature.

For each intended capability, classify it as implemented, partial, absent, deliberately deferred,
or unverified. Inspect relevant tests and configuration alongside source. Search alternate names,
shared libraries, integrations, and deployment components before declaring something absent.
Record the search scope when absence cannot be established conclusively.

Inspect operational needs where they affect the purpose: collection and ingestion, persistence
and retention, freshness, failure diagnosis, recovery, access boundaries, data quality, and
visibility of degraded operation. Avoid a generic enterprise-feature checklist. Do not require
accounts, notifications, exports, or dashboards merely because other apps have them.

Keep evidence classes separate: source implementation, test results, captured UI, deployed
behavior, and reported runtime facts. A green fixture does not prove live integration; a source
review does not prove the running service uses that source. Run focused, non-mutating checks only
when needed to settle a finding and allowed by project guidance. Do not launch broad gates or
contact production systems automatically.

## 3. Assess the gaps

Group findings into these distinct categories:

1. **Missing planned capability:** supported by an applicable requirement or accepted design.
2. **Incomplete workflow:** parts exist but the user cannot complete the intended outcome.
3. **Operational gap:** a concrete weakness prevents users from trusting or sustaining the outcome.
4. **Documentation or roadmap drift:** intent, implementation, and recorded completion disagree.
5. **Proposed improvement:** useful new scope inferred from the purpose, not an existing commitment.

For each substantive finding, identify the intended outcome, actual behavior, user impact,
specific source evidence, and the smallest coherent next step. Include dependencies and existing
feature IDs where relevant. Merge duplicate symptoms of the same gap. Explain whether a gap is
outside a deliberately narrow initial release; do not call that release broken merely because a
later phase is unfinished.

Prioritize by impact on the core purpose, reliability of evidence, and dependencies. Explain the
recommended order. Avoid invented urgency, deadlines, effort estimates, or completion percentages.
Keep speculative suggestions separate from confirmed gaps and state what would resolve uncertainty.

## 4. Deliver the review

Lead with a concise verdict: intended purpose, implemented scope, and the most consequential gap.
Then provide:

- A prioritized list or table of confirmed gaps, their practical effects, and linked file/line evidence.
- Operational improvements and new proposals, clearly distinguished from committed requirements.
- Material documentation contradictions and roadmap omissions.
- Explicit non-goals and already implemented features that should not be rebuilt.
- A recommended sequence of next steps and any decision that materially affects scope.
- Review boundaries: source revision or working-tree scope, checks actually performed, and runtime
  or UI claims not verified. Do not claim the app works without its required verification.

Before finishing, check every absence claim against the inspected implementation, remove stale
findings, and verify that recommendations preserve the app's purpose and constraints. Do not
silently convert the report into implementation work or backlog writes.
