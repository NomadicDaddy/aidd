---
name: instruction-history-sweep
description: 'Sweep the instruction files agents load (AGENTS.md and CLAUDE.md files, and a Summon team''s rules, policy, registrations, notes and session prompts) for prose that narrates history instead of stating what holds now. Reports each passage with file:line and a present-tense rewording, and edits nothing. Use for a scheduled instruction-file sweep, or to check instructions for "used to" or "now does" wording.'
metadata:
    aidd-category: metadata
---

# Instruction History Sweep

Instruction files are read as the rules in force. A passage that says how something used to work,
or who did a job before, costs every session that loads it, and it invites a reader to follow the
old way. History already has places to live: changelogs, decision logs, records and git. This skill
finds history in instruction files and proposes present-tense wording for each passage. It never
edits a file.

## Usage

```
instruction-history-sweep [path...] [--out <file>]
```

- `path`: files or folders to sweep in place of the default surfaces below. The caller's access
  boundary (rule 2) applies to these too.
- `--out`: where to write the report. The default is
  `<applications-root>/.records/instruction-history-sweep/instruction-history-sweep-YYYY-MM-DD.md`.
  It must be a new file that rule 3 accepts.

## Rules

1. **Read-only.** Write only the report. Never edit, stage, commit or post a swept file, and never
   send a finding to its owner yourself. The caller routes the report.
2. **Stay inside the caller's access.** Read only what the caller may read under its own rules,
   whether a surface is a default or a given path. A Summon seat reads the team's shared files and
   only its own notes, registration and session prompt, never another seat's private runtime,
   unless its team rules grant it more. List every surface left out this way under "Not read: not
   authorised", so the report shows the gap rather than hiding it.
3. **Write the report only to a new file.** Before writing, refuse the target if it already exists,
   if it or any folder on its path is a link or junction, if it falls inside a swept surface, or if
   it is inside a repository and `git check-ignore` does not report it ignored. Create missing
   folders, then write once. Never overwrite or append.
4. **Every finding is evidence.** Each one gives `file:line`, quotes the passage exactly, and says
   in one clause what makes it history.
5. **Never copy a secret.** Session prompts and registrations can hold credentials, tokens, nonces
   and keys, and the report may be mirrored to backups. Quote a passage that holds a credential-,
   token-, nonce- or key-shaped value with that value replaced by `<masked>`, and say in the
   finding that it was masked.
6. **Decision citations stay.** A message or record id (`#12345`), or a decider and date in
   parentheses, says where a rule in force comes from. It is not history, and the rewording keeps
   it.
7. **A rule about earlier things is present tense.** "Versions already stamped stand" governs
   existing artifacts today, so it is not a finding. Neither is a hold or handover with a future end
   ("until v1.3, then the next owner"), which states a plan in force.
8. **Files whose job is history are out of scope** (see [Not swept](#not-swept)).
9. **An empty result is bounded.** "No findings" covers only the files the report lists as read.
   Give the file and line counts so a reader can see what was looked at.

## Surfaces

With no `path`, sweep every surface below that exists and the caller may read (rule 2). Skip a
missing one and list it under "Not found" in the report.

- **Applications root:** `<applications-root>/AGENTS.md` and `CLAUDE.md`, and every file they
  include with an `@path` line.
- **User instructions:** `~/.claude/CLAUDE.md` and every file it includes with `@path`, plus any
  other agent CLI's global instruction file the caller names.
- **Repositories:** every tracked `AGENTS.md` and `CLAUDE.md` in each first-level repository under
  `<applications-root>` (`git -C <repo> ls-files`), never `node_modules` or a worktree.
- **Summon team store:** in the team folder (`$SUMMON_HOME` when set, otherwise the store the caller
  names), `team-rules.md`, `AGENTS.md`, `JOIN TEAM.md`, `policy/` except `policy/decisions/`,
  `policy/skills/*/SKILL.md`, and for each seat the caller may read: its notes (`<seat>.md`), its
  registration's expertise and domain text (`<seat>.json`), and its
  `runtime/<seat>/session-prompt.md`. A seat running the sweep for itself reads only its own.

**A generated file is reported against its source.** A session prompt is assembled from other files
(the team rules, the seat's notes, the startup text). For each finding in one, search the source
files the caller may read for the same passage and report the source's `file:line`, noting the
prompt line too. Report against the prompt alone only when no readable source holds the text, and
say so. The same passage in a source and in its generated copies is one finding.

### Not swept

Changelogs; decision folders and any `*provenance*` file; diaries; records, reports and audit
output; memory stores; scratch folders; mailboxes and room logs; git history; and this skill's own
files, which quote the wording they look for.

## What counts as history

Flag a passage when it tells how things were, or how they changed, instead of what holds now:

- **Before and after:** "used to", "previously", "formerly", "originally", "no longer", "was changed
  to", "was moved", "was renamed", "replaced the old", "now X instead of Y".
- **Who did it before:** "X once did this, now Y does", "took over from", "moved from X to Y",
  "is freed from".
- **A story told as the reason:** "on 12-03 a seat did X and Y broke, so...". The rule stays. Its
  reason becomes one present-tense clause plus the decision id, and the story goes.
- **Freshness markers:** "new:", "(updated 12-14)", "now also", "as of <date>", "recently", "the old
  rule", "the new rule".
- **A finished move told as a move:** "since the switch to X", "after the migration".
- **An archive inside an instruction file:** a section whose heading or opening marks it as past
  work, such as "Archive" or "History". Report it once, as a section, and propose moving it to the
  owner's records.

Not findings: decision citations, rules about existing artifacts, holds with a future end, the
current status lines a handoff or notes file exists to carry (what is in flight, what is done, what
waits), and history wording quoted as an example inside a rule that forbids it.

## Workflow

1. **Resolve the files and the target.** List every file to sweep with its line count. Record
   anything unreadable, excluded or not authorised, with the reason. Check `--out` against rule 3
   now, and stop before reading if it is refused.
2. **Find candidates.** Search each file, case-insensitive, for the wording above, for example:

    ```
    used to|previously|formerly|originally|no longer|instead of the old|the old |the new rule|was (changed|moved|renamed|replaced)|took over|now (also|does|owns|runs)|as of [0-9]|recently|since the (switch|move|migration)|^#+ *(archive|history)
    ```

    The list orders the reading. It is not the filter: history often uses none of these words.

3. **Read every file in full.** Judge each candidate in its paragraph, and catch the passages the
   search missed. Apply the rules above. When unsure, report it with "owner to decide" and say why.
4. **Write the rewording.** State the same rule, with the same scope and the same decision ids, in
   the present tense, and drop the narrative. When a passage carries no present-tense rule at all,
   propose deleting it. Never make a rule stricter or looser. When present tense would change what
   the passage requires, write "owner to decide" in place of a rewording.
5. **Name the source and its owner.** Give each finding the file to edit (the source, for generated
   files) and who edits it: from the caller's ownership map when one is given, otherwise the
   repository, store file or seat that holds it.
6. **Write the report** to `--out`, checking rule 3 again just before the write, then print its
   path and the counts.

## Report

```markdown
# Instruction history sweep, YYYY-MM-DD

Swept: N files, M lines. Findings: F (per surface: ...). Not found: ...
Not read: ... (unreadable, or not authorised)

## <source file>

| Line | Passage                                     | Why it is history        | Proposed wording      | Owner   |
| ---- | ------------------------------------------- | ------------------------ | --------------------- | ------- |
| 42   | "Bob once ran the sweep, but now Tom does." | names the previous owner | "Tom runs the sweep." | <owner> |
```

Group findings by source file, in surface order. List files with no findings under one closing
"Clean" line, so a reader can tell clean from unread.
