# Checkpoint Rules

Field-level rules for `<applications-root>/.dance-state.json`. The shape itself is in
`../state-schema.json`. Treat its declared top-level properties as the allowlist. No runtime
validator rejects extra fields, so an undeclared convenience field can survive a resume while still
violating the checkpoint contract.

`perApp` is the per-app record of record, keyed by app slug. Each entry carries `A`, `B`,
`D1_supertest`, and `D2_smokeqc` — each one `pending`, `ok`, `failed`, or `skipped` — plus
`D3_committed` (the upgrade commit, or null) and `lastError`. Use those four status values and no
others: nothing validates this file, so an invented status such as `completed` survives into the next
resume and reads as neither done nor pending. There are no top-level `completed` or `failed` arrays.
Per-app outcomes go in `perApp`; use the schema's named top-level fields for their declared facts and
`notes` for other phase-wide evidence and owner decisions.

**A checkpoint from an older schema is never resumed.** Schema version 1 is from the retired flow,
in which the dance shipped the template (`bumpSize`) and tagged apps (`D3_tagged`). Phase 0 renames any
checkpoint whose `version` is not `2` to `.dance-state.v{version}-<timestamp>.json`, reports the
preserved path, and initializes a fresh checkpoint.

**A checkpoint helper writes only the fields it was asked to write.** Nothing validates this file. A
reusable note-appender that also carried a hardcoded `phase` write silently reset the phase after
Part C had closed it in the v3.43.3 dance, and the wrong value survived through all of Part D1.
Read, mutate the named fields, write back; never restate a field the caller did not name.

## Resume

`--resume-from <A|B|C|D>` reads `.dance-state.json` and skips all earlier phases. Within the phase it
resumes, skip every app whose `perApp` field for that phase is already `ok`, and re-run the ones
marked `failed` or `pending`. A dance interrupted partway through a fan-out leaves apps already
committed; re-running those repeats work the checkpoint has already accounted for.
`--skip-parts` still skips whole parts regardless of `perApp`.

Part C is the exception, because it writes no `perApp` fields. Resume it from the backlog instead:
re-run C1's enumeration and skip every feature already at a completed, passing status. The feature
records decide what is left; `notes` only describes what the interrupted run believed it had done.

**Phase 0 gates every resume.** It runs unconditionally, and steps 2 and 4 require the released
template tag and clean trees in every scoped app, so an interrupted dance cannot resume until the
app it died in is committed or reset. `spernakit.psd1` is gitignored and follows the apps, so a
half-upgraded fleet also needs `bun run fleet-manifest:sync` before `check:fleet-manifest` will pass.
Neither is a deviation from the dance; both are the price of resuming it.

Always run preflight and validate that the checkpoint's scope and template version match before
resuming. If
flags changed either value, rename the checkpoint to `.dance-state.mismatch-<timestamp>.json`, report
the preserved path, initialize a fresh checkpoint, and restart from Phase 0. Narrowing `--scope` to a
subset counts as such a change: edit the checkpoint's `scope` to the intended list before launching,
so the flag agrees with it, or the resume discards the checkpoint and starts the dance over.
