---
name: hygiene
description: 'Run the current aidd HYGIENE audit (canonical definition at <aidd-root>/audits/HYGIENE.md) against a project, following its phases, checklists, and report templates. Use for a code-hygiene audit, a cleanliness or dead-code sweep, or running HYGIENE on an app.'
metadata:
    aidd-category: audit-remediation
    aidd-contracts: execute-audit
    aidd-references: audits/HYGIENE.md, audits/SEVERITY_CLASSIFICATION.md
    aidd-run: audit
    aidd-run-audits: HYGIENE
---

# Code Hygiene Audit

> **Canonical source**: [audits/HYGIENE.md](../../audits/HYGIENE.md).
>
> **Where this runs**: this skill is for a session outside aidd, such as your own coding agent. Launched from aidd itself (the panel, a pipeline or the Director), `hygiene` doesn't run as a skill session: aidd starts the audit run directly, because a skill session would start a second aidd run from inside the first.

Execute the HYGIENE audit as defined in `.aidd/audits/HYGIENE.md` (staged into this project; or `<aidd-root>/audits/HYGIENE.md` when running inside the aidd repo). Follow all phases, checklists, and report templates from the canonical audit definition.

## Usage

```
hygiene <app>
```

Resolve the target app locally, then run aidd audit mode from `<aidd-root>`:

```bash
bun run start -- --project-dir <app-dir> --audit HYGIENE
```

Return the report and verified findings through the audit mode `AIDD_RESULT` contract. Let aidd
persist the accepted report at `.aidd/audit-reports/HYGIENE-YYYY-MM-DD.md` and any findings under
`.aidd/features/audit-hygiene-*`; do not write those artifacts directly. Use the aidd-local
`execute-audit` skill's prior-report discovery rules when comparing results.
