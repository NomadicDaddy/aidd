---
name: devdiary-update
description: 'Review recent activity across application repositories and apply development diary and story updates. Use to update the dev diary or devlog, or capture recent cross-project work.'
metadata:
    aidd-category: metadata
    aidd-outside-project: changes other projects too
    aidd-contracts: humanize-docs
---

# Dev Diary & Dev Story Update

Review recent development activity across the project roots and apply updates to the development diary (per-day entry files) and development story (narrative retrospective).

## Usage

```
devdiary-update [repository-path ...]
```

## Target Files

- **Technical diary entries**: `<applications-root>/beazley.org/devdiary/YYYY/MM/DD.md` - Detailed technical log with code changes, architectural decisions, and technical reflections
- **Non-technical diary entries**: `<applications-root>/beazley.org/devdiary/YYYY/MM/DDhl.md` - Plain-language fact sheet for non-technical audiences (family, friends, stakeholders)
- **Dev story**: `<applications-root>/beazley.org/devdiary/devstory.md` - Phillip's first-person retrospective, in Parts. A run extends it and refreshes its dated facts, and never restructures it (Phase 6)

The diary moved here from `<applications-root>/devdiary/entries` on 2026-10-16 (Phillip #13122,
plan #13121). The folder is ignored by beazley.org's Git, so it has no Git history of its own:
never commit diary files to beazley.org, and never take a date or watermark from Git. Prettier does
format it (Phillip #13258), through beazley.org's `.prettierignore` only (Phase 8 step 23). The
old devdiary repository, retired to `D:\applications.prevers\devdiary`, holds the history up to the
move and is read-only.

## Entry Types

### Technical Entry (DD.md)

Technical entries capture the detailed work for future reference and technical continuity:

**Content focus:**

- Specific code changes and their locations
- Technical decisions and rationale
- Architecture patterns and trade-offs
- Problem-solving approaches
- Technical constraints and workarounds
- Library/framework choices
- Database schema changes
- API endpoints added/modified
- Build and deployment changes

**Tone:** Precise, technical, detailed; assumes programming knowledge

**Audience:** Future self, other developers, technical maintainers

### Non-Technical Entry (DDhl.md - "high level")

Non-technical entries are a **plain-language fact sheet**: raw material a human can later draft a blog post or story from. They are NOT finished prose. Voice, analogies, and lessons get added by the human (or by a deliberate pass with the humanize-docs skill) - never by this skill.

**Content focus:**

- What problem was being solved (in plain language)
- Why it mattered (user-facing benefit, business value)
- What was accomplished (features delivered, bugs fixed, progress made)
- How long it took
- Concrete moments worth telling later - recorded as verbatim detail (what happened, the numbers, the error message), NOT as a framed anecdote with a punchline
- What's next (plain language roadmap)

**Tone:** Plain, factual, jargon-free. A bullet list a family member could follow.

**Audience:** The human author drafting a future post; secondarily family, friends, non-technical stakeholders

**Translation guidelines:**

- Replace technical terms with plain language equivalents where possible
    - "Added TypeScript types to API client" → "Made the app more reliable by defining clear rules for how data flows"
    - "Refactored authentication flow" → "Improved how users log in - fewer bugs, smoother experience"
    - "Migrated to Elysia framework" → "Upgraded the engine that powers the website - it's faster and more maintainable"
- Focus on outcomes, not implementation
- Record facts and specifics; do not narrativize them

**Style constraints (both entry types, hard rules):**

These are the highest-risk subset of the humanize-docs rules; the full style contract is `.aidd/skills/humanize-docs/SKILL.md` (staged; or `<aidd-root>/skills/humanize-docs/SKILL.md` in the aidd repo) and applies to every piece of prose this skill writes. They exist because generated "engaging" prose reads as AI-written and is nearly impossible to humanize afterward. Do not produce:

- Aphorism or lesson lines ("Rewrites are tuition, not waste", "Silence is not proof")
- Contrastive framing ("X isn't Y - it's Z", "the difference between A and B")
- Analogies of any kind - record the fact; the human adds the analogy if they want one
- Punch fragments ("Filed, fixed.")
- Numbered "what this taught me" lists - a single plain "possible lesson:" bullet is the maximum
- Paragraphs engineered to land a point or button
- Em dashes and en dashes (`—` and `–`) anywhere in prose - use a plain hyphen or restructure the sentence. This includes bullet lead-ins (`**project 1.2.3 — summary.**`), which is where they concentrate; write `**project 1.2.3: summary.**` or split into two sentences. Leave dashes inside code spans, paths, and fenced blocks alone.

**Reflections: required shape.**

A `Reflections:` bullet records an observation and the specific thing it was observed in. It is not the place to say what the observation means in general. Every bullet must name its anchor - a file, a project, a version, a run, a number. A sentence that would still parse and still sound true with every specific detail deleted is a maxim; either put the specifics back or drop the bullet.

- Good: `possible lesson: smoke:qc reported a pass in aidd on a cached run that had skipped the test suite entirely`
- Bad: `possible lesson: a passing gate is only evidence if you have seen it fail on the defect it is supposed to catch`

Zero reflection bullets is a valid outcome for a day. Do not manufacture one, and do not order the bullets so the broadest sits last - the final bullet gets read as the entry's conclusion, which is how these turn into aphorisms.

## Instructions

### Phase 1: Determine the Scan Window

1. **Find the most recent diary entry** by listing files in `<applications-root>/beazley.org/devdiary/` recursively and identifying the newest `YYYY/MM/DD.md` OR `YYYY/MM/DDhl.md` file by path (lexicographic sort). Parse the date from the path. This is the diary cutoff date.

2. **Read devstory.md** and find the `_Last updated:` footer line. Parse the date (format: `Month DD, YYYY`). This is the story cutoff date.

3. **Use the older of the two dates** as the scan start date. If either source is missing or
   unparseable, fall back to the other one; if neither parses, scan the last 30 days. State the date
   and rationale in the report, then continue directly.

    The scan start date is the **boundary day**. When it has an entry pair, those files were written
    partway through the day and cover only the activity known then. The boundary day remains in
    scope; Phase 8 amends it instead of skipping it. Establish its **watermark** from the pair's
    own text, never from Git or a file's modification time (a pair is written minutes after the
    scan it records, so its mtime overstates coverage):

    - The last `_Covered through: YYYY-MM-DD HH:MM Zone_` line in `DD.md`. Phase 5 writes one at
      the end of every entry and addendum. A correction or formatting edit does not move it.
    - For a pair written before that line existed, the latest coverage the pair states in words
      (for example "Coverage ends at October 16, 12:48:04 p.m. CDT"), or the time in its latest
      "Later that day (after HH:MM)" heading, whichever is later. A heading gives only where its
      addendum started, so this is an earlier, conservative boundary: read that addendum and do
      not restate what it already records.
    - If the pair states no time at all, use the start of the boundary day, read the pair, and add
      only what it does not already record.

    Say in the report which of these gave the watermark. If neither file exists, use the start of
    the boundary day and treat it as a normal new-entry day rather than an addendum.

4. **Report the window** to the user before continuing:
    - Last diary entry: {date} ({path})
    - Dev story last updated: {date}
    - Boundary day: {date}, already covered through {watermark}
    - Scanning for activity since: {scan start date}

### Phase 2: Scan Git Repositories

5. **Discover repositories**: By default, scan every repo-holding root: `D:\amiga`,
   `D:\applications`, `D:\infra`, and `D:\scripts`. When a run scans fewer, its report names each
   root it skipped and why. If a listed path is itself a Git repository, include that repository; otherwise,
   inspect its direct child directories for repositories. Skip paths that do not exist and
   deduplicate repositories by their resolved Git top-level path.

    When explicit repository paths are supplied, scan only those repositories instead of the
    defaults. Recognize both `.git` directories and `.git` files, verifying each candidate with
    `git rev-parse --show-toplevel`.

6. **Scan each repo** for commits since the scan start date:

    ```bash
    git -C <repository-path> log --after="{scan-start-date}" --format="%h %cI %s"
    ```

    Use the committer timestamp (`%cI`) for both the boundary comparison and later calendar-day grouping. An author date can precede the commit watermark and misdate an addendum.

    Run all git log commands in parallel since they are independent. Record per repo:
    - Total commit count
    - Date range of commits
    - Notable commit messages (version tags, major features, architecture changes)

7. If **zero repos** have commits since the cutoff, report "No significant changes since {date}", skip Phases 3-5, and continue to the Dev Story evaluation so its dated facts and footer are still refreshed (Phase 6 step 17).

### Phase 3: Read Supporting Data Sources

For each repository that had commits since the cutoff, read the relevant data sources. Skip repos with zero commits.

8. **Read changelogs**: for each repo, check these locations in order and read the first one found
   with entries after the scan date:

    1. `.aidd/CHANGELOG.md`
    2. `docs/CHANGELOG.md`
    3. `CHANGELOG.md`

    Different projects use different ones; do not assume a given repo has any particular file, and
    do not skip a repo just because the first location is missing.

    Extract entries dated on or after the scan start date, but on the boundary day use only evidence for commits after the watermark. For long files, use date headers to find the relevant section; do not read the entire file.

9. **Read roadmap and feature metadata** (if they exist), in each repo:

    - Roadmap: `.aidd/roadmap.json`
    - Feature metadata: `.aidd/features/*/*.json`

    Both are optional. A repo with neither is still in scope for the diary; it just contributes
    commit history rather than planned-work context.

10. **Read package.json** for each active project to get current version numbers.

### Phase 4: Synthesize Findings

11. **Group commits by committer calendar day** from the `%cI` timestamp. Each day with meaningful development activity gets its own entry pair. Days with only trivial commits (merge commits, automated version bumps, or generated diary-only commits) do not get entries.

    On the boundary day, only commits after the watermark are new material. Everything at or before
    the watermark is already recorded in the existing entry; do not restate it.

12. For each day, determine:
    - Which projects were active and what happened in each
    - The dominant **Phase** label: Architecture | Frontend | Backend | Collector | DevOps | Bugfix | Research | Tooling | Template
    - Key decisions made and their rationale
    - Reflections: observations worth recording, each anchored to the file, project, version, or run it came from (see "Reflections: required shape" above). None is an acceptable answer.

13. **Cross-project synthesis**: When multiple projects advanced together on the same day (e.g., Spernakit release + derived app upgrades), synthesize them into a single coherent entry for that day.

### Phase 5: Draft Diary Entries

14. For each day without an existing entry pair that warrants an entry, **draft TWO new entry files**: one technical (`DD.md`) and one non-technical (`DDhl.md`). For a boundary day with an existing pair, draft paired addenda using the same section shapes instead of new files.

**Technical entry format (DD.md):**

    ```markdown
    # DayOfWeek, Month DD, YYYY: Title

    **Phase:** {phase}

    **What changed:**

    - {bulleted list of concrete changes, organized by project if multi-project}

    **Decisions & rationale:**

    - {explanation of key decisions}

    **Reflections:**

    - {observations, each naming the file, project, version, or run it came from; omit the section entirely if the day produced none}

    _Covered through: {YYYY-MM-DD HH:MM Zone of the scan, from `date`}_
    ```

**Non-technical entry format (DDhl.md):**

    ```markdown
    # DayOfWeek, Month DD, YYYY: Title

    **What happened:**

    - {plain-language bullets: what was built/fixed/decided, why it mattered, who benefits}

    **Numbers and specifics:**

    - {counts, versions, durations, error messages, and names; verbatim detail worth telling later}

    **How it went:**

    - {flat bullets: what was hard, what went smoothly, and anything amusing; facts only, no framing}

    **What's next:**

    - {plain language look-ahead}
    ```

    - The `# H1` heading uses full date format: `# Wednesday, February 19, 2026: Title`
    - Titles are plain and factual (e.g., "Spernakit v3.1.29 and fleet upgrade", "Deleted the auto-apply script"), not clever or evocative - the human names the post later if one gets written
    - Technical file path: `<applications-root>/beazley.org/devdiary/YYYY/MM/DD.md`
    - Non-technical file path: `<applications-root>/beazley.org/devdiary/YYYY/MM/DDhl.md`
    - End every technical entry and every technical addendum with the `_Covered through: ..._`
      line, taking the time from `date` at the scan, never typed by hand. It is the next run's
      watermark (Phase 1), so it states how far the scan reached, not when the file was written.
    - Create parent directories (`YYYY/MM/`) if they don't exist
    - Ensure both entries cover the same day's activities but with appropriate audience and tone

### Phase 6: Evaluate the Dev Story

Phillip rewrote devstory.md on 2026-12-03 (Steward #82265). A run keeps the shape he gave it:

- `# The Deeper Story`, a `##` subtitle, and two opening paragraphs: the span and size of the
  diary, then a note on the sources.
- `## Part N: <title> (<date range>)` sections in order, each several paragraphs of plain prose.
- `## Where things stand (<Month D, YYYY>)`: a dated snapshot of unfinished work, then of the
  versions that are public.
- The `_Last updated: <Month D, YYYY>_` footer.

15. **Evaluate whether the window adds to the story.** Add to it ONLY if any of these occurred:
    - A new application framework or template era began
    - A major architectural pivot happened (new stack, new paradigm)
    - A project achieved a significant milestone (first production release, v1.0)
    - A new tool or methodology was introduced that changed the development workflow
    - A project was rebuilt, retired, or fundamentally restructured

    **Do NOT add to it for:** routine features, version bumps, audit remediations, incremental template improvements.

16. If it does, **extend the last Part**:
    - Append paragraphs after the last Part's last paragraph, before `## Where things stand`.
    - Move the end of that Part's date range to the month of the newest material added, in the
      heading's own style: `(mid-September to December 2026)`, and across a year
      `(mid-September 2026 to January 2027)`. Keep its start and its title.
    - Never edit an earlier paragraph or an earlier Part, and never add a `## Part` heading.
      Phillip decides where a Part begins. When the material looks like a new era, write it into
      the last Part anyway and name the possible new Part in the report as a question for him.
    - **Voice:** first person, as the story is written. Where an entry records a decision of
      Phillip's, write it as his ("I"). Where it records only that something was done, leave the
      doing with the agent, teammate or tool the entry names. Never write "the user", and write
      aidd in lowercase (Notes). Use the exact dates, numbers, versions and names the entries
      give, and let a paragraph end on a fact rather than a lesson. The style constraints above
      apply in full. The voice reference is the
      Parts as Phillip wrote them, with the first-person guidance in
      `.aidd/skills/humanize-docs/SKILL.md` (staged; or `<aidd-root>/skills/humanize-docs/SKILL.md`
      in the aidd repo; including its `personal-voice.md` sidecar when present).

17. **Refresh the story's dated facts** on every completed scan, whether or not step 16 added
    anything. Change nothing else.
    - **`## Where things stand`:** its heading date, and the date and part of day in its first
      sentence (first "As of the morning of December 3"), become the scan's, by the same rule as
      the opening's span below. Change each stated fact the entries show has changed: remove an item that
      finished, replace a public version that a newer publication superseded, and add unfinished
      work the window's entries record. Leave every sentence that is still true as written. A
      version is public only on publication evidence (a GitHub Release, a published package, or
      the version a deployed site serves), never on a tag or a stamp on main. Keep its two
      paragraphs, unfinished work and then public versions, and never append dated sections
      under it.
    - **The opening's span:** its end, "to the <part of day> of <Month D, YYYY>" (as first
      written, "to the morning of December 3, 2026"), becomes the scan's date, with "morning"
      (before noon), "afternoon" (before 6 p.m.) or "evening" from the scan's local time. Its
      month count (first "twenty-seven months") becomes the whole months from August 26, 2024 to
      the scan's date, in words.
    - **The opening's diary size,** counted under `<applications-root>/beazley.org/devdiary/`:
      day entries are `YYYY/MM/DD.md`, plain-language companions are `YYYY/MM/DDhl.md`, session
      reports are every other `.md` under a `YYYY/MM/` folder, and the total is their sum.
      devstory.md is not counted. Before anything is written, step 18 shows these counts as
      **projected**: the files there now plus the new files this run plans to create. Step 22
      counts again after step 21 has written, and the story takes the observed totals.
    - **The `_Last updated:` footer:** the scan's date.

### Phase 7: Present Proposed Updates

18. **Present all proposed updates** to the user before writing anything:
    - **New technical diary entries** - show each drafted entry in full, with its target file path
    - **New non-technical diary entries** - show each drafted entry in full, with its target file path
    - **Boundary-day addenda** - show each appended section in full, with its target file path
    - **Dev story changes** - show the paragraphs added to the last Part and its heading change, or "Nothing added - milestone criteria not met"; and any possible new Part, as a question for Phillip
    - **Dated facts** in devstory.md - show the refreshed `## Where things stand` section in full, the opening's span and size sentences before and after (its counts labelled projected, step 17), and the `_Last updated:` change

19. Apply the presented updates directly in the same run; the report is the review surface.

### Phase 8: Apply Updates

20. Apply the updates directly.

21. **Write diary entry files**:
    - Create `<applications-root>/beazley.org/devdiary/YYYY/MM/DD.md` (technical) for each new entry
    - Create `<applications-root>/beazley.org/devdiary/YYYY/MM/DDhl.md` (non-technical) for each new entry
    - Create parent directories if they don't exist
    - **Days other than the boundary day are never rewritten.** If a file already exists for that date (either `DD.md` or `DDhl.md`), skip that entry (do not overwrite) and report the conflict in the run summary for later review
    - **A boundary day with an existing pair is amended, not skipped.** Append a `## Later that day (after HH:MM)` section - HH:MM being the watermark - to both `DD.md` and `DDhl.md`. The appended section carries the same bullet sections a new entry would (`**What changed:**`, `**Decisions & rationale:**`, `**Reflections:**` in the technical file; `**What happened:**`, `**Numbers and specifics:**`, `**How it went:**`, `**What's next:**` in the non-technical one), and the technical addendum ends with its own `_Covered through: ..._` line. Append only - never edit the text above the appended section. If the boundary day produced nothing after the watermark, leave both files untouched and say so in the report. If only one file in the pair exists, report the conflict and change neither file

22. **Update devstory.md**, and only as Phase 6 allows:
    - Append any added paragraphs to the last Part, before `## Where things stand`, and move that
      Part's end date
    - Replace the `## Where things stand` section with its refreshed text
    - Count the diary again by step 17's rule, now that step 21 has written. Update the opening's
      span and size sentences, and the `_Last updated:` footer, to the scan's date and these
      observed counts. When they differ from step 18's projection (an entry step 21 skipped as a
      conflict, say), report each difference and its cause
    - Leave every other line as it is. Then format and check devstory.md with the diary files in
      step 23

23. **Format and verify** exactly the diary files this run wrote or amended, and devstory.md, from
    `<applications-root>/beazley.org`:

    ```bash
    bunx prettier --ignore-path .prettierignore --file-info <one written diary file>   # once per file
    bunx prettier --ignore-path .prettierignore --write <each written diary file>
    bunx prettier --ignore-path .prettierignore --check <each written diary file>
    ```

    First, run `--file-info` once for each file (it accepts exactly one path; two in one call is a
    usage error), and each must report `"ignored": false`. If any reports `true`, stop
    and report it: an ignore rule (in `.prettierignore` or elsewhere) has come back, and the next
    two commands would skip that file and still exit 0. `--ignore-path .prettierignore` is required
    for the same reason: Prettier otherwise also reads `.gitignore`, which ignores the whole diary
    folder. Pass only this run's files, never the folder, so earlier entries are left as they are.
    A non-zero `--check` is a failure to report, not to work around.

## Notes

- The diary is a source-material log. Dry facts are the goal - personality and voice get added by the human when a fact sheet becomes a post. A generated entry that reads like a finished, polished story is a defect, not a bonus.
- The dev story is Phillip's first-person retrospective, rewritten by him on 2026-12-03. Match the Parts as he wrote them, under the style constraints above; when in doubt, plainer wins.
- Write aidd in lowercase, never "AIDD", in every file the skill writes: diary entries, their plain-language companions and the dev story (Phillip, 2026-12-03, #82323). Keep a capitalized form only inside quoted literal text, such as a commit subject or a code identifier.
- When scanning git logs, focus on substantive development - ignore merge commits and automated-only version bumps.
- When multiple projects are active simultaneously, look for the narrative thread that connects them (template enabling apps, tools enabling workflows).
- If there has been no meaningful development since the last update, say so clearly and do not create empty entries.
- A run started partway through a day can only record that day up to the moment it runs. The boundary-day amendment in Phase 8 is what recovers the rest on the next run, so it is not optional cleanup - without it, every scheduled run permanently drops the tail of the day it starts from.
- When meaningful activity warrants diary coverage, update both the technical and non-technical
  entry variants. Refresh the story's `_Last updated:` date on every completed scan, even when no
  diary entry or narrative milestone is warranted.
- The non-technical entries (hl.md) should stand alone as understandable fact sheets without
  requiring the technical entries for context.
