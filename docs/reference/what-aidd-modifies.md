# What aidd Can Modify

aidd is a local tool. It runs on your machine, works against the project folder named by
`--project-dir` (a project run refuses to start without the flag; it does not fall back to the
current directory), and talks to an AI backend you configure. This page describes its file
changes, Git operations, shell access, and network activity.

Most managed writes go to the selected project, aidd's runtime data, or user configuration.
That is not a host-level filesystem boundary: agent and recipe shell commands can access other
locations with your account's permissions. Code-changing runs can also create commits, including
through aidd's completion recovery. Usage telemetry stays local.

## Your project's `.aidd/` metadata

Every managed project has an `.aidd/` directory that aidd owns. This is where it keeps the spec,
feature records, run history, and reports:

| Path                                 | What it is                                                         |
| ------------------------------------ | ------------------------------------------------------------------ |
| `.aidd/spec.md`                      | Your project spec (written once at onboarding, then yours to edit) |
| `.aidd/features/<id>/feature.json`   | One file per tracked feature                                       |
| `.aidd/roadmap.json`                 | Feature-to-milestone mapping                                       |
| `.aidd/app.json`                     | How the project's app is started for live checks, if declared      |
| `.aidd/CHANGELOG.md`                 | Per-change log aidd appends to                                     |
| `.aidd/findings-ledger.jsonl`        | Append-only audit-finding lifecycle events                         |
| `.aidd/runs.jsonl`                   | The run ledger: one line per run, with its pipeline session if any |
| `.aidd/landings.jsonl`               | One line per held run that `aidd land` landed or closed            |
| `.aidd/iterations/*.log` / `*.json`  | Per-iteration output and metadata                                  |
| `.aidd/audit-reports/*.md`           | Audit reports                                                      |
| `.aidd/reports/artifact-refresh/`    | A run's test-scenario catalog, kept when aidd put scenarios back   |
| `.aidd/reports/records/`             | Temporary copies `aidd records` makes before it changes a file     |
| `.aidd/reports/consolidation-guard/` | Start bytes of findings a consolidate-features run broke, per run  |
| `.aidd/audits/`, `.aidd/_common/`    | Audit definitions and templates copied in from aidd                |
| `.aidd/.stop`                        | The stop signal (see [Stopping a run](#stopping-a-run))            |
| `.aidd/runtime/app-data/`            | Copies of the declared fixture that a live check runs on           |
| `.aidd/checkout-lease/`              | The checkout lease, only when the project is not a Git repository  |

Metadata-only work is held to that boundary **mechanically**. The web pipeline's read-only steps,
and any CLI run launched with `--write-allowlist .aidd`, declare an `.aidd`-only allowlist: aidd
snapshots the git worktree before the backend runs and compares it afterwards. What happens to a
write outside the allowlist depends on whose checkout it is:

- **A run in its own worktree.** Every difference from the snapshot is the run's, so aidd reverts
  the out-of-bounds writes, retries the iteration once with the violation named in the prompt, then
  fails the run (exit 76) if it happens again. A triumvirate run skips the retry and fails on the
  first violation.
- **A CLI run in your live project tree.** aidd reverts nothing and does not retry. The run is
  charged only with the paths its own tool calls named, and with paths lost to a destructive git
  command it ran. aidd names those and fails the run (exit 76). Any other change outside the
  allowlist is one the run's tool calls didn't name. The guard can't tell who made it, so it keeps
  the change as it is, lists it in the run summary as not attributable to the run, and doesn't fail
  the run over it.
- **A pipeline step in your live project tree.** aidd reverts nothing. It names every changed path
  outside `.aidd/` and fails the step. The step's check cannot tell its writes from edits you or
  another agent made while it ran, and reverting them used to delete work that was never the
  step's. The files are left exactly as they are for you to sort out.

A plain coding run declares no allowlist because it is allowed to change source. This checks the
worktree after execution; it does not sandbox a shell process or prevent it from accessing files
elsewhere on the host.

Existing test scenarios are kept the same way. After each iteration, aidd compares
`.aidd/testing-scenarios.md` with the copy it took before the backend ran. A scenario is a
numbered item, or a table row named by its first cell. In a catalog that numbers its scenarios
as headings (`## 3. Title`), each scenario is its whole section up to the next heading at its
level, steps, deeper headings and fenced code included (a `#` line inside a fence is code, not a
heading). `#### Scenario 1.2: Title` headings work the same way, and so do journey headings such as
`## J21 — Title`, whose name is the letter and number alone (`J21`). A catalog with journey headings
can list its other journeys in a table outside those sections, and each row that opens with a journey
(`J4-capacity-review`) is a scenario too.
Each is compared with its own earlier text. It counts as dropped when its number or name
is gone, or when its text changed in any way other than rewrapping. If the run's
`.aidd/CHANGELOG.md` entry doesn't list that scenario, with what changed and the source reason,
under a "Corrected or retired scenarios:" line, aidd puts that scenario back as it was. The run's new
scenarios, and its changes to others that are listed, stay. Every run is told that form before it
writes. aidd puts the whole earlier catalog back only when it can't tell the two versions' scenarios
apart safely, for example when the run renumbered them, used a number twice, changed the
details written below a scenario, or gave a table other columns. That also undoes the
run's other changes to the catalog, listed corrections and new scenarios included. aidd first saves the
run's version under `.aidd/reports/artifact-refresh/`, so nothing is lost, including an edit someone
else made while the run was going. A run that deleted the catalog leaves no version to
save: aidd restores the file and says so. The run summary lists the scenarios that were lost without a
listed reason, says whether only those or the whole catalog went back, and names the saved file. If the run wrote about scenarios in its changelog
entry, aidd adds a line there that says the same. A catalog in a format aidd can't read scenarios from, or one it fails to read, is
never passed: the run summary says it was not checked.

### Changing records by hand: `aidd records`

`aidd records` is the one command for changing a project's records by hand, and the one a
consolidate-features run uses for its folds and notes trims. It files a
record with its roadmap mapping (`intake`), edits one (`change`), closes one after its merge
(`close`), folds a completed finding into the record that owns it (`fold`), or removes one with its
mapping (`remove`). It also files the project's app declaration (`app`). `aidd records --help` lists each operation's options.

- **It writes nothing unless you pass `--apply`.** Without it, it prints each file it would write
  with the file's sha256 before and after, and the check-features result for the project as the
  change would leave it. Under each file it prints what it writes: every changed field with its
  whole new value, as JSON, so a record's full `notes` array and any control character show
  exactly; removed fields by name; a roadmap mapping by its own path, such as `features.<id>`,
  with any key that isn't a plain name quoted (`m["3.11"]`); for the findings ledger, the appended
  lines, or its whole new content if an earlier line changed or the old file didn't end a line;
  and, when the bytes change but no value does, a line saying only the formatting or key order
  differs. It also prints the `--expect` flags that `--apply` needs.
- **`--at <YYYY-MM-DDTHH:MM:SS[.sss]Z>` pins the time it stamps.** Every time the operation
  writes (`updatedAt`, `completedAt`, a note's date, a ledger event) takes that UTC time instead
  of the clock, so a check and a later `--apply` with the same inputs and `--at` print the same
  after hashes, and a review can bind to the exact bytes written. Under the flags to add, the check
  names the `--at` to keep. A malformed time, a rolled-over date such as `02-30`, or a time later than
  the clock is refused. A pinned `fold` copies to `.aidd/reports/records/<time>-fold-<id>/`, and a
  pinned notes trim (a `change` that rewrites one record's `notes` and nothing else) to
  `<time>-change-<id>/`, where the trim is verified against the original. Both refuse that folder if
  it already exists, and the check prints it. Other operations keep the dated folder.
- **It refuses with `--apply`** while any aidd run is active in the project, including one whose
  heartbeat has gone stale. It also refuses unless every file it writes is named with
  `--expect <path>=<sha256>` (or `=absent` for a new file) and still has that hash. It holds the
  project's checkout lease while it writes, so a run can't start part-way through and a second
  apply refuses. Under the lease it also refuses if any record, the roadmap, the findings ledger
  or the app version changed after it read them, such as a hand edit to another record, since its
  validation was made from those.
- **One run may use it from inside itself.** A consolidate-features run stages the command as
  `.aidd/bin/aidd-records.js`, built from the running aidd's own source, and records the bundle's
  sha256 in its active-run record. The bundle stays in `.aidd/bin/` after the run, and the next
  consolidation run builds it again. From that bundle, the run may apply a `fold`, or a pinned
  notes trim whose `notes` stay a list of strings and whose `updatedAt` is the `--at` time (left
  out, the command stamps it so). The hash shows the caller runs this aidd's own build of the
  command; it does not tell runs apart. The command proves the caller: the run named by `AIDD_AGENT_RUN_ID`
  must be a live consolidate-features run, hold the checkout lease under the same run id, pid and
  process start time, and be an ancestor of the calling process with that pid and start time.
  `AIDD_EXT_RUN_ID` is never read for this. The apply then takes a claim of its own beside the
  run's lease, so a second apply refuses. It checks the proof again, and that no other run is
  active, after taking the claim and once more just before it publishes. Any other caller,
  operation or extra active run gets the same refusal as before. The run's agent can write the
  project's `.aidd` folder, so this proof keeps out stray and forged callers but is not a
  security boundary; the run's consolidation guard still checks what the run changed.
- **It writes only the named change.** It keeps each file's layout, and refuses a file it can't
  reprint byte for byte. It also stamps `updatedAt` unless you set it yourself, and follows the
  store's own rules: `completedAt` on completion, the findings-ledger event when a finding first
  completes, the approval status for new planned work beyond MVP, and the milestone's priority for
  a new record without one.
- **It validates before writing.** It runs check-features' rules over the whole project as the
  change would leave it, and refuses anything the project didn't already have wrong, including a
  record left without a roadmap mapping or a mapping left without a record. Problems that were
  already there don't block it, with one exception: it refuses in a project with no
  `.aidd/roadmap.json`, because there every record lacks the one mapping it needs.
- **A `fold` keeps the owner's spec.** The text of `--spec-file` replaces the owner's whole spec, so
  the command refuses, with or without `--apply`, when a numbered criterion or a paragraph of the
  old one is missing or worded differently, and names each. New numbers, new line breaks and added
  criteria are fine. `--replaces <number>` (repeatable, by the old number) names a criterion
  changed or dropped on purpose, `--replaces text` the text around the criteria, and
  `--replaces all` the whole old spec. A spec without numbered criteria is compared as one text, so
  only `--replaces all` fits it. The owner's fold note lists what was replaced.
- **It archives first, then publishes all or none.** Every file it touches is copied to
  `.aidd/reports/records/<date>-<operation>-<id>/` with a manifest. If a write fails, or a written
  file can't be read back holding exactly the planned bytes, the files already written are
  restored from that archive, and the command exits 1 naming the file. If the restore fails too,
  or a restored file can't be read back to confirm it, it keeps the archive and the staged files,
  names each unconfirmed file, and prints the steps to restore by hand. When it refuses before
  publishing, it removes only the archive and staged files it created itself. An archive folder or
  staged file left by an earlier operation makes it refuse, and that file is kept. aidd never
  removes these copies after a successful apply, but they are temporary: a cleanup of
  `.aidd/reports/` may take them, so no note aidd writes points to one. check-features warns when a
  record's `notes` still name a copy that is not on disk.

### Dismissing an audit finding

`aidd findings dismiss` and the panel's **Dismiss** action remove an audit finding you don't want to
act on. Each first adds one `dismissed` event, with your reason and note, to
`.aidd/findings-ledger.jsonl`. Then it deletes the finding's folder under `.aidd/features/` and its
roadmap entry. Only a finding in `backlog`, `blocked` or `waiting_approval` can be dismissed. The
command has no preview, so run `aidd findings dismiss --help` first; it lists the reasons and exit
codes.

## Your project's source code

aidd only edits your actual source in **code-changing modes**: a normal `coding` run, a `todo` run,
a `directive` that asks for changes, or a `triumvirate` run. In those modes the AI backend edits
files to do the work you asked for, exactly like a developer would.

Audits, interview, validation, and the web pipeline's metadata-only steps are intended to leave
application code unchanged. They can still write metadata, reports, and run records.
`--check-artifacts`, for example, writes `.aidd/.artifacts-check.json`.

**Fresh-project scaffolding** adds missing starter files such as `.editorconfig`, `.gitignore`,
`.prettierrc`, `eslint.config.js`, `package.json`, and a `frontend/` skeleton. Those bundled starter
files do not replace existing files.

**Copies of your shared files.** aidd also copies the `sharedDirs` and `sharedFiles` you configured,
such as a workspace `AGENTS.md`. Shared directories land by basename at the fresh project's root,
during initializer-phase runs only, without a `.git` folder inside them. Shared files are copied on
every run except validation runs, to a project-relative target or the source filename at the root.
Audit runs restrict those copies to `.aidd/`; other runs honor their write allowlist when present.
`aidd stage` copies none of them.

- **They don't show up as changes.** Before aidd writes a copy that Git neither tracks nor ignores, it
  names that file in its block of the repository's `info/exclude`, for example `/AGENTS.md`. So
  `git status` stays as it was and `git add --all` leaves the copy out. Each file of a shared
  directory has its own line, so your other files in that folder stay visible.
- **aidd writes only over its own copies.** It keeps the path and hash of each copy it made in
  `aidd-shared-copies.json` beside the exclude file, or in `.aidd/shared-copies.json` when the project
  isn't a Git repository. When the shared file changes, the next run updates its copy. A file aidd
  has no entry for is yours, even with the same content, and so is a copy you have changed: aidd
  neither overwrites nor hides it, and the run names it in a warning. That includes copies made
  before aidd kept this list, and the copies in a project folder you have renamed or moved since.
  Delete such a file if you want aidd to copy and update it again.
- **Your project's rules win.** aidd never copies over a file Git tracks. Where a rule such as
  `!AGENTS.md` shows the path to Git, the file isn't copied, and a copy aidd made earlier is removed.
  When aidd can't write the exclude file, it goes on without the copies it can't hide. The run says so
  in a warning.
- **Worktrees share one exclude file.** A line that hides a copy in one worktree hides that path in
  all of them. If you have a file of your own there in any worktree, other than those aidd makes for its
  runs, the line goes and aidd removes its own unchanged copies at that path. If a run writes a file of
  its own there in its worktree, `git status` doesn't show it, but aidd looks for it before it removes
  the worktree: it saves the file on `refs/aidd/kept/<run id>`, or keeps the worktree and says why.
  A plain `git add` of that file is refused as ignored, so the run's commits don't hold it. Take it
  from the ref, for example with `git show refs/aidd/kept/<run id>:AGENTS.md`, or from the worktree.
- **Keep `aidd-shared-copies.json` if you copy a shared file into a nested `.aidd` folder,** such as
  `docs/.aidd/`. Without the list, aidd can't tell that file's line from one for a staged skill
  reference. The line then stays, also over a file of your own, and a file a run wrote there can be
  lost with its worktree. Everywhere else no file is lost with the list; aidd's own copies then
  only count as yours.

Deploy configuration (a `Dockerfile`, `wrangler.toml`, CI workflow, …) is never emitted
autonomously. It comes only from the `deployment-readiness` skill — a code-changing
directive run you launch yourself (one-shot or via the maturity ladder's Release evidence
stage) — and that skill also only fills in what's missing, never overwriting existing config. The
skill may add a missing `deploy` script to `package.json` when the project already shows what
deploying means (it never adds one that only fails with a message), and creates or gap-fills
`.aidd/deployment.md` while preserving its hand-written sections. The bundled `deploy` recipe runs
your project's own `deploy` script; aidd never stores or handles deploy credentials.

## Git

- **Init:** aidd runs `git init` on a fresh project **only** if you pass `--init-git-after-scaffold`
  (the web "create project" flow opts in). If git isn't installed it skips this and carries on.
  Creating a project from a template or a GitHub repo is the other init path, in three lanes. From
  a GitHub repo, aidd shallow-clones the source (`--depth 1`), deletes its `.git`, and inits a fresh
  repository in its place. The built-in Spernakit template is a full clone of
  `web.spernakitTemplateRepo` (at `web.spernakitTemplateRef` when set) into
  `<dataDir>/templates/spernakit`, kept and reused until the repo or ref changes, unless
  `web.spernakitInitScript` points at a checkout; its `scripts/init.ts` then creates the project.
  A `web.templates` entry runs its own configured `initCommand`.
- **Git hooks:** except in audit and validation runs, when aidd creates `.aidd/` in a git repository the project itself owns, it
  copies smokestack's managed hooks into `scripts/smokestack/hooks/` (a `pre-push` hook that blocks
  a push carrying `.aidd/` metadata and refuses a push that rewrites or deletes remote history when
  an aidd agent issues it, and a secret-leak guard on commits and merges in `pre-commit`,
  `pre-merge-commit` and `commit-msg`), points the repository's local `core.hooksPath` at that
  folder, and stages those files so they survive a clone. **Often it installs none of them**, and
  leaves the repository as it is:
    - when the repository has commits and does not already track the managed `pre-push`, and either
      ignores `.aidd/` (the standard `/.aidd/` rule in `scaffolding/.gitignore`, so this is the usual
      case for an existing repository) or its history deleted that hook;
    - when the run's `--write-allowlist` does not include `scripts/smokestack/hooks`;
    - when the repository's `core.hooksPath` is already set to `scripts/smokestack/hooks`. Those
      hooks are smokestack's delivered copies, so aidd adds, replaces and reconfigures nothing there,
      even when a hook is missing; smokestack's own delivery check reports a missing one;
    - when the repository already has its own `core.hooksPath`, real `.git/hooks`, hooks in the old
      `.githooks/` layout, or a `pre-push` aidd did not write.

    In those cases aidd installs, configures and stages nothing, and leaves any hooks the
    repository already has exactly as they are. So the guards described here are present only if
    the repository brought its own: hooks in the old `.githooks/` layout, for example, may still
    carry both, while a repository that ignores `.aidd/` and never had them has neither. A
    repository with no commits yet (a fresh project) has decided nothing, so it takes the hooks,
    subject to the other checks.

    aidd never writes a hook or guard through what is already at its name. A hook already there is
    never written: aidd keeps one of its own and leaves any other alone. aidd reports the install as
    incomplete and writes nothing for that hook when:
    - the hooks folder, or a folder above it inside the repository, is a link or junction;
    - a guard's name holds a link whose target is gone, a directory, or anything aidd can't
      inspect;
    - on a fresh install, with no hook there yet, a guard's name holds any link or a file with a
      second hard link.

    Beside a hook aidd keeps, a guard already present as an ordinary file, a hard-linked file or a
    link that resolves is not written, so it is left as it is. The push hook is installed first,
    so a refusal at the commit hook leaves the push hook installed on its own.
    A new hook or guard is put in place by a hard link, so on a volume without hard links (FAT,
    exFAT and some network shares) aidd installs no hooks and reports the install as incomplete.

- **Exclude file:** aidd keeps a block of lines in the repository's `info/exclude`, between
  `# >>> aidd staged skill references (managed; do not edit)` and `# <<< aidd`. It names the skill
  references aidd stages under `.aidd/` and the copies of your shared files, one line for each file.
  Lines outside the block are never changed. aidd changes the block under a lock file,
  `info/exclude.aidd.lock`, which it removes afterward.
- **Template baseline:** aidd creates a `chore: import ... template baseline` commit after
  creating a project from a GitHub repository, whose history it replaces with a fresh one. The
  built-in Spernakit template and `web.templates` entries leave the new project's history to
  their own initializers.
- **Completion recovery:** aidd can commit source changes in an existing project when a backend
  exits without an accepted completion marker. The selected feature must already be marked
  completed with `passes: true`. Recovery checks that dirty source paths were clean at run start
  and recorded as written by the run, then reruns `smoke:qc` (or `smoke:qc:fast` if that is the
  only available gate) before attempting the commit. Unknown ownership, surviving pre-run changes,
  or a missing or failing gate prevent recovery. It stages attributed paths, not the whole tree;
  normal Git hooks still apply.
- **Local ledgers:** `.aidd/runs.jsonl` records unreviewed
  run metadata, including AI-written summaries, commit subjects, file paths, token and cost totals, which
  is ignored in every profile and never committed. `.aidd/findings-ledger.jsonl` is local too: it
  keeps emitted, suppressed, recurred, dismissed, and remediated finding events even after a
  feature directory is removed.
- **Lease files:** runs take leases so that two runs never work on one feature, or write to one
  checkout, at the same time. A feature lease is a claim file under `aidd-feature-leases/` in the
  repository's common Git directory, which every linked worktree shares. A run that may write to
  its checkout also holds a claim under `aidd-checkout-lease/` in that checkout's own Git
  directory, or under `.aidd/checkout-lease/` when the project is not a Git repository. A run
  removes its claims when it ends, and a claim whose process is gone is removed by the next run
  that looks. `aidd leases` lists the feature leases held against a project. While the panel writes
  a project's `.aidd` records, and while a held run publishes its own, the writer briefly holds a
  claim under `aidd-checkout-lease-metadata-write/` beside the checkout lease, so neither overwrites
  the other. A panel write waits up to 15 seconds for it, then answers 409 and changes nothing. A
  project that is not a Git repository has no such claim.
- **Agent commits:** in a code-changing run, the AI backend may also commit work as part of its
  instructions. Review the selected recipe and skill before launching work that includes commits.
- **Run metadata commit:** at the end of a run, aidd commits `.aidd/` records as
  `chore(aidd): record run metadata`. Only `.aidd/roadmap.json` and `.aidd/features/*/feature.json`
  qualify, and only those Git shows as changed or new (not ignored) at run end and that are not
  byte-identical to how the run found them; ledgers and iteration logs never do. That is a
  comparison with the run-start content, not a record of who changed the file, so a record edited
  by anyone during the run is included. Where no record is tracked (the standard ignores `.aidd/`)
  there is nothing to commit, but a record a repository still tracks is committed even if
  `.aidd/` is also ignored. If anything at all is already staged, even an eligible record, aidd
  stages and commits nothing and reports the records as held, so staged work never rides under
  its message. If git refuses the commit, aidd tries to unstage the records again and reports any
  it could not. aidd makes no commit for a run the consolidation guard stopped: its records stay
  uncommitted and unstaged for you to review. Commits the agent made itself are not rewritten;
  the run summary names them. Recover a finding from its start bytes under
  `.aidd/reports/consolidation-guard/` within 7 days: aidd never deletes them, but a cleanup that
  prunes `.aidd/reports/` older than that does.
- **Coding worktree merge-back:** a coding run with `--worktree` that succeeds, or that stops as
  flailing (exit 75) after committing earlier work, merges its `aidd/run-<id>` branch back into
  the project's current branch. It merges only into a clean live
  tree (no tracked changes and no untracked files that aren't ignored). The live checkout only
  fast-forwards: a merge commit, and any conflict resolution aidd attempts, is made in a scratch
  worktree first. A dirty live tree, a live branch that moved in the meantime, an unresolved
  conflict, a merge commit that a git hook refuses, or run `.aidd/` changes that collide with
  changes made to the live records during the run each park the run (exit 77) and keep the branch
  and worktree for you to finish. If such a record change lands just after the code merge, the merged code stays and the run's metadata
  changes are withheld for you to reconcile. Any other failed run is not merged: its worktree is
  removed, unless its evidence could not be saved, in which case the worktree is kept. The
  run's `.aidd/` edits, which were not written back, are copied first to
  `.aidd/reports/evidence/runs/<run>/metadata/`: changed files under `files/`, deletions listed in
  `deleted.txt`. That also covers a run in which aidd itself hits an error, but not a process that is
  killed outright. If that copy fails, the worktree is kept. Before
  removing it, aidd keeps any uncommitted source on `refs/aidd/kept/<run id>`, and any commits not
  already on the branch the project checkout had when the run started. The run's `runs.jsonl` line
  always names that ref. A record the run worked on that is still open also gets a pointer to it
  in its blocking context. A completed record is left alone, and an open one that can't take the
  pointer (one waiting for approval with no blocking context, a held park, or one aidd couldn't
  write) is named under
  `keptPointerUnwritten` in that line. `git log refs/aidd/kept/<run id>^1`
  shows the commits, `git branch <name> refs/aidd/kept/<run id>^1` takes them up, and
  `git update-ref -d refs/aidd/kept/<run id>` removes the ref once you no longer need it. If aidd
  can't write the ref, or it doesn't read back as the run's commits, the branch and worktree stay.
- **Held for review (`--hold`):** a coding, validate or directive run with `--worktree --hold` never merges. When it
  succeeds with commits, aidd locks its worktree, keeps its `aidd/run-<id>` branch, and publishes the
  hold: it writes the run's record changes to the project, then pins the run's base, head, branch,
  worktree, guarded paths and target (the branch checked out when it started) in `<git common dir>/aidd/held/<run>.json`. Both are first written to a
  journal at `<git common dir>/aidd/publish/<run>.json`, which goes once the pin is written, so a
  crash partway can be finished. The run's `runs.jsonl` line carries the same pin, and is read only
  when the pin file is gone. Both files name the project folder they were written from, and aidd
  refuses to read them from another checkout of the repository. The run stops as
  `held_for_review` (exit 77), and the feature it worked on is written back as `blocked`
  with a held-for-review blocking context naming the branch and head, and a `waitsOn` sentence. The panel shows it as held
  and refuses to approve it or change its status (409) until it is landed. A held flailing run
  (exit 75) is kept the same way, and so is a directive run that stopped to ask a person (exit 1,
  `blocked_needs_user_input`) when its worktree is clean and the checks below pass. A run with no commits leaves nothing to hold: aidd writes its
  metadata back and removes its worktree, unless the worktree has uncommitted source changes. In
  that case the run is withheld and its worktree kept, as it is when aidd cannot read the run's
  state, lock the worktree, save its evidence, write its metadata back, find its guard evidence,
  or the branch moved. A withheld run's line records why, and a hold that published nothing unlocks
  the worktree again. One that stopped partway through publishing is withheld too, but its worktree
  stays locked: `aidd land` finishes it. The reaper keeps
  any worktree named by a ledger line, a held pin or an unfinished publication journal, and keeps
  every worktree when it can't read one of them.
- **A hold several steps share:** `--hold-session ID` names the pipeline session a hold stays open
  to, and `--hold-run ID` makes a later run of that session join the hold instead of making a
  worktree. A pipeline session launched with **Hold for review** sets both, and closes the hold when it ends
  ([recipes](recipes.md)). The run works on the held branch, on top of the earlier steps,
  and sees the records they completed as completed. It joins only when the worktree is exactly what
  the last step published: the branch at the pinned head, locked as this hold, with no uncommitted
  source and every iteration file already copied. Otherwise it stops, and a record, branch or pin is
  changed only to finish a publication that was cut short. While it runs, the pin names it. New
  commits or record changes move the pin, and every record the hold parked then names the new head.
  A run that adds nothing leaves the pin's head alone. A run that fails, leaves uncommitted source,
  deletes a parked record or drops a held commit leaves the pin where it was, and its worktree and
  branch are kept for you.
- **`aidd land --project-dir DIR --run ID`:** checks a held run and writes nothing: no index or
  object writes, with optional git locks off. It prints the branch, the destination ref and tip,
  the commits to land, and the `--head` and `--expect-ref` to apply with. Adding
  `--apply --head SHA --expect-ref REF=SHA` lands it, under the checkout lease and only with no run
  active, as a fast-forward of the checked-out branch: aidd refuses a dirty checkout, a different
  ref or tip, a moved branch, a destination that isn't an ancestor of the head, and a landing the
  staged-reference guard refuses. Before the first change it writes a journal to
  `<git common dir>/aidd/land/<run>.json`, outside the working tree. It then updates the tree and,
  once git is still in that state, moves that branch, and only that branch, with a
  compare-and-swap. The landing counts only if HEAD still names the branch, at the head, with the
  head tree in a clean index and working tree; otherwise it keeps the journal, records nothing,
  puts nothing back and prints the branch's old and new tips and what it found. It rolls the tree
  back only when the move failed with the checkout unchanged. Don't switch branches in the landing
  checkout while `aidd land --apply` runs; if you do, land stops, records nothing and prints what
  it saw. It appends one flushed line to
  `.aidd/landings.jsonl` (finishing a torn last line first) and reads it back before cleaning
  up. It unlocks and removes the worktree only when git still registers it at the pinned path on
  the run's branch, at the head, locked as this held run, and clean. Once the worktree is gone, it
  deletes the run's restore points (`refs/aidd-checkpoints/<run>/`), and the branch when no worktree
  has it checked out. It removes the journal and the pin file once the landing is
  finished; the landing line keeps the pin that landed. The pin file is what it
  lands from; the run ledger line is used only when there is no pin file. A hold lands once, at
  whatever head it landed.
  Land refuses a hold while its pipeline session is open or a run is working in its worktree. When
  the session won't come back, `--close-session ID --reason TEXT` marks the pin closed, only with
  no run active. Nothing joins the hold after that, and the landing line's pin keeps the reason.
  If a landing was interrupted, the next apply finishes it from the git state, and only from a
  state it can identify. Otherwise it refuses, keeps the journal and prints what it found.
  When the target already contains the held head, because a later run built on it or a person merged
  it, nothing is left to land. The check says so, names the target and its tip, and prints the same
  `--apply` flags. Applying them closes the hold: `.aidd/landings.jsonl` gets a line with
  `alreadyIn`, the pin goes, and the worktree, its lock, the restore points and the branch go under
  the same conditions as after a landing, so a worktree with changed tracked `.aidd` files stays
  with its branch. The target doesn't move, and the project's checkout isn't touched, whatever
  branch it is on. aidd refuses, and changes nothing, when the target or the run's branch has moved
  since the check, when the held worktree has uncommitted source or isn't provably the run's, or
  when an aidd run is active. That another branch contains the head, the checked-out one included,
  closes nothing. A hold made before aidd recorded the target needs
  `--already-in refs/heads/BRANCH`, at the check and with `--apply`, to name it by its exact ref
  name. A run's own branch (`aidd/run-…`) never counts. Before a later apply finishes an interrupted cleanup, after
  this or any landing, the branch must still have the work. Commits that aren't in the target keep
  the hold: dropping them stays a person's decision.
  A hold whose publication was cut short is finished first, from its journal: each `.aidd` file
  still as the journal found it is written, then the pin. The check only reports it, and prints the
  `--apply` that finishes and lands it and the `--settle` that only finishes it. If someone changed
  one of those files in the meantime, aidd stops there and names it. The panel, runs and `aidd
records` can't change one while it is being published. An editor can: a save that lands in the
  instant between a file's check and its replacement is lost.
  `--settle --head SHA --keep PATH=SHA256`, as the check prints it, keeps that file as it is and
  writes the rest; it refuses a file that has changed again. The landing line's pin records what was kept.
  `aidd land --project-dir DIR --run ID --complete --head SHA` then completes every record the hold
  parked, with the landed commit in a dated note, as `aidd records close` does. It writes only those
  records, can be run again, and leaves a completed one alone. "Land it" on a session's page starts
  the same two commands, one after the other.
- **Worktrees:** coding runs configured with `--worktree`, and audit runs by default, execute in
  a separate git worktree (under your temp dir, or the panel's data dir) on an `aidd/run-<id>`
  branch. Audit worktrees start at the project's committed HEAD with a copy of its `.aidd/`;
  uncommitted live source is not included. Accepted audit results are persisted by aidd into the
  live `.aidd/`. Agent-written metadata is not copied back, and audit source is never merged.
  At run end, tracked differences against the starting pin are recorded as an audit integrity
  violation (exit 76) and the checkout is removed. Inspection failures retain the checkout and
  fail the run. Runtime iteration evidence is written canonically; agent-written iteration files
  are discarded with the checkout, including on rollback. `--audit-live-tree` explicitly opts out and records a
  warning; an audit without a committed HEAD otherwise refuses to run. A worktree changes the
  agent's working directory; it does not restrict its account's access to other host paths.
  Before the agent starts, locked Bun projects receive one frozen dependency install in the checkout,
  including dev dependencies, with `--backend=copyfile` to avoid writable cache hardlinks. An owned
  temporary Bun config overrides production-only install without editing tracked configuration.
  Missing/unsupported locks, conflicting package managers, escaping local dependencies, failed
  installation, tracked edits or stop/timeout prevent provider execution. Setup and execution share
  one deadline starting before worktree creation, so setup leaves only the remaining run budget.
  Unconfirmed child cleanup retains the checkout against both CLI rollback and the orphan sweeper.
  Setup evidence and scrubbed
  output persist under live `.aidd/reports/audit-setup/`. Normal lifecycle scripts retain host account
  permissions; Bun's cache and Summon's Electron cache can be written outside the checkout. This is
  not host confinement: declared lifecycle scripts can also modify shared Git metadata such as hooks,
  so their effects need review when authorizing the audit. Projects without a root JS manifest skip
  installation. Changed local Git configuration, effective or common-directory hooks stop before the provider; only
  fingerprints are recorded, and changes are not automatically reverted. Refs, packed refs, info files
  and other worktree administration data are outside this inspection. Build output and live
  databases are not otherwise copied. Other measurement prerequisites still need authorization or
  matching retained evidence; disclose missing tools rather than claim a product defect or use the
  live tree. The explicit live-tree opt-out does not install dependencies.
- The native agent's shell policy rejects recognized destructive git commands (`git reset --hard`,
  `git checkout .`, `git clean -fdx`, `git push --force`). It also rejects a command that writes
  to or deletes a `.git` directory through a redirection, `rm`, `rmdir`, `unlink`, `mv`, `tee`,
  `cp`, `install`, `ln`, `dd` or a `find` that deletes from a start path under `.git`, so `rm -rf .git` and
  `printf … >> .git/config` are refused before they run, while reads such as `cat .git/config`
  are not. In-place editors (`sed -i`, `perl -i`), `truncate`, `touch`, `mkdir`, `chmod` and
  `chown` on `.git/` are not covered, nor is a `find` that only reaches `.git` through its
  predicates or by descending into it (`find . -path '*/.git/*' -delete`, `find . -delete`). This command-text check is not a guarantee against every
  way executable code can discard work; see the shell boundary below.
  External backend CLIs apply their own permission controls.
- The panel's two operator-only actions, **discarding working-tree changes and the terminal**,
  require the configured web token from every caller, loopback included, so an agent cannot reach
  them with a plain request to the local panel: the rest of the panel trusts a loopback caller,
  and an agent on the same machine is one. Without `web.authToken` the terminal is switched off
  and Discard is refused. See
  [configuration](./configuration.md#credentials-in-the-environment).
- Every process that acts for an agent, an external backend CLI or the native agent's bash tool,
  carries `AIDD_AGENT=1`. Where the `pre-push` hook above is installed, it reads that variable and
  refuses a non-fast-forward push or a remote deletion from such a process, whichever CLI or shell
  issued the command. In a repository without that hook (see the cases above), no hook refuses
  them; only the native agent's shell policy, which recognizes `git push --force` in a command's
  text, stands in the way, and an external backend CLI has only its own controls. The operator's
  own pushes are not affected.
- That hook is skipped by `git push --no-verify` and by a `core.hooksPath` that doesn't lead to it.
  The native agent's shell policy refuses `--no-verify`, and refuses a push in a command that sets
  `core.hooksPath`, `remote.<name>.push`, `remote.<name>.mirror`, an include, or a substitute
  `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM`. `git config` and `git remote add --mirror` may not write
  those settings, and an alias the command defines is judged as what it expands to. It does not
  stop a program or a redirect from writing `.git/config` directly, or an alias already in a config
  file. An external CLI running with its permission checks bypassed has no aidd shell policy at
  all. Only the remote's own protection against non-fast-forward pushes (a protected branch, or
  `receive.denyNonFastForwards`) closes those.

## Configuration

aidd reads two config files:

- `~/.aidd/config.json`: your user-level settings (roots, default backend/model, web options)
- `<project>/.aidd/aidd.config.json`: optional per-project overrides

The per-project file is yours alone — aidd **never writes it**. The user-level file you can also
edit by hand, but saving the web **Settings** page rewrites it: the panel writes the merged result
back to `~/.aidd/config.json` with owner-only permissions (`0600`, in a `0700` directory), because
that file may hold your provider API keys, `web.authToken`, and the Telegram bot token. Secret
values are never read back out to the browser — the Settings page shows them as set-or-unset.

Better still, keep the credentials out of the file entirely. Provider keys, `web.authToken`
(`AIDD_WEB_AUTH_TOKEN`), and the Telegram bot token (`AIDD_TELEGRAM_BOT_TOKEN`) can all come from
the environment instead. This matters because an agent asked to inspect your configuration reads
that whole file, and whatever is in it leaves with the answer. Saving the Settings page never
copies an environment-supplied credential into the file. See
[configuration.md](./configuration.md#credentials-in-the-environment).

## The control panel's data and logs

When you run the web control panel it keeps its state under the aidd checkout (or under
`web.dataDir`):

- `data/aidd-panel.db`: a local SQLite database holding run and invocation history, pipeline
  sessions, director state, diary index, system and browser metrics, and UI settings. Single-writer
  locked. System and browser samples are retained for up to 30 days.
- `data/telemetry-gaps.journal`: launch-history gaps the database couldn't take, one timestamp per
  line, and nothing else. The next start applies them to `telemetry.coveredSince` (below) and
  deletes the file; it is usually absent.
- `data/scheduled-no-project/`: where a scheduled task with no project runs. aidd keeps it a Git
  repository of its own, so such a run's Git work never reaches a checkout the data directory sits
  in.
- `logs/backend.pid`: the running backend's PID
- `logs/backend.log` and `logs/backend.error.log`: detached backend output. Each active file
  rotates at 10 MiB while the panel is running, with at most five archives retained for no more
  than 30 days.
- `logs/backend-restart.log` and `logs/backend-restart.error.log`: output of the supervisor that a
  panel restart starts. The running backend rotates them on the same 10 MiB threshold, keeping five
  archives for at most 30 days; after a restart that fails, they stay as they are until the next
  backend runs.
- `logs/ai-calls.jsonl`: a local log of AI-call timing, provider/model, endpoint host, request size,
  success/error details, source/surface, optional project/run identity and token counts, and
  **never prompt text or model output**. It rotates at 10 MB with at most five archived files.
- per-run execution logs and heartbeat files under the data dir. Terminal transcripts are retained
  for up to 90 days and share a 1 GiB cap; when the cap is exceeded, the oldest terminal
  transcripts are removed first. Logs belonging to active runs are never deleted. Terminal run,
  pipeline-session, and invocation history is retained for up to 365 days.
- `data/director/`: each Director cycle's working files (its context, fleet summary, agent input
  pages and output). The same 365 days apply to Director history: a finished cycle is removed with
  its suggestions and these files, a Director chat with its messages once it has been idle that
  long, and a finished scheduled-task occurrence with its target snapshot. A cycle whose automatic
  launch is still owed, or that has a suggestion being launched, is kept, and so is a chat that a
  message or a cycle is still using. A cycle's files go before its record, so a file that can't be
  removed keeps the record for the next sweep. Nothing is removed through a `data/director` that is
  a link or junction.

All of it is local. None of it leaves your machine.

## Recipe shell steps

Recipes can include `shell` steps that run **arbitrary commands**. This is the riskiest thing aidd
will do on your behalf, so it's worth understanding:

- Shell steps run `bash` with a starting directory validated against your configured `allowedRoots`.
  A step whose directory falls outside those roots fails before anything runs. This validates the
  starting directory, not the command's subsequent filesystem access; commands retain the host
  account's permissions and do not pass through the native agent's shell policy.
- A recipe shell step's environment is filtered to a narrow allowlist of runtime and shell
  variables (`PATH`, `HOME`, `TEMP`, `SHELL`, …). Provider API keys are **not** among them, so a
  shell step never receives one.
- Recipe definitions are **operator-trusted** files. You or a template supply them; a coding
  agent with write access to the aidd checkout can also edit `recipes/*.json`. Review those
  changes before launch. The shell-step executor runs the stored command without the native
  agent's shell policy.

## Project commands and your environment

Other commands aidd runs in a project are the project's own, not a recipe's, and they inherit the
environment aidd itself was started with, less aidd's own `AIDD_WEB_AUTH_TOKEN` and
`AIDD_TELEGRAM_BOT_TOKEN` (`buildProjectCommandEnv` in `shared/src/subprocess-env.ts`):

- the dependency install before an audit, including the packages' lifecycle scripts;
- the quality gate completion recovery reruns;
- an app's start and stop scripts. When the panel boots, it also starts again an app it launched
  whose process is gone, one attempt each and 30 seconds apart. An app you stopped stays stopped.
  A run or pipeline session launched from the panel also starts the project's app when the address
  in the project's configuration isn't answering, so that the agent can check the UI. aidd stops
  that app when the last run or session using it ends, unless the panel restarted in between: then
  the app stays up. It never stops an app that was already running, or one you stopped or restarted
  yourself in the meantime. An app the project declares is not started this way: see
  [Declaring how an app is started](#declaring-how-an-app-is-started);
- a template's init command;
- the `git` commands aidd runs in the project, and therefore any Git hooks the project has.

So a provider key you keep in the environment that starts aidd reaches those commands and
anything they start. aidd does not copy keys from its config file into that environment: a key
only in `~/.aidd/config.json` stays with aidd and its backend CLIs.

### Declaring how an app is started

A project can say in `.aidd/app.json` how its app is started, so that a run can check the UI when no
app is running:

```json
{
	"command": ["bun", "backend/server.ts", "--port", "4100"],
	"dataArguments": ["--library", "{dataDir}"],
	"fixture": "test/fixtures/library",
	"port": 4100
}
```

- `command` is run from the project's root. The first element is a program name or path without
  spaces. The app must listen on loopback only, on `port`,
  and it must run the code of the checkout it is started in, because a run checks its own edits. An
  app that runs from a built image needs a script that builds the image from the checkout and then
  starts it; `docker run` on an image built earlier shows the code of that build.
- `port` is best one of its own, not the port you use the app on every day: whatever answers there is
  used for the check, and a check writes to it.
- `dataArguments` point the command at a data folder; aidd puts its path in place of `{dataDir}`.
- `fixture` is a folder of synthetic data, committed to the project.

All four are required. `aidd records app --project-dir <dir> --from <file>` checks it and prints what
it would write; run it again with `--apply` and the `--expect` flags it printed to file it.

Before each iteration aidd checks whether the app answers at that port:

- **It answers:** the agent uses it and starts nothing. If a run started that server, it is not the
  project's app but that run's code and data, so the live check is blocked until somebody stops it.
- **It doesn't:** aidd copies the files Git tracks in `fixture` to a new folder under
  `.aidd/runtime/app-data/`, and tells the agent that it may start this one command on that copy. The
  agent has to stop it before the iteration ends. aidd stops what is left of it where it can, removes
  the copy, and names the server in the iteration's record under `verificationServer`: command, port,
  data folder and `stopResult`. A copy that something still holds open is left for a later run to
  remove. `stopResult` is `stopped by the agent`, `stopped by aidd`, `still running`, or
  `never seen answering` when the command ran but no server ever answered, so nothing was checked.
- **Another run may start it now:** one run at a time may use the port, so the live check is blocked
  for this iteration. The claims are files under `.aidd/runtime/app-data/ports/`.
- **The declaration is invalid, or its fixture is missing or not committed:** the agent is told to
  start nothing, and a record that needs a live check is parked as `blocked`. A configured port isn't
  used in place of an invalid declaration; only aidd's own panel address still is. The same holds for a
  coding run in a project with neither a declaration nor a configured port.

Only a run that can owe a live check gets the start: a coding, todo, triumvirate or validate run. An
audit or a directive run uses an app that answers. When a declared app isn't running, it hears nothing
about it, unless the panel tried to start the app and couldn't.

An app with a configured port but no declaration is started by the panel, for the runs it launches. A
run launched from a terminal starts nothing: start the app yourself first, or its live check is
blocked. The same goes for the panel when the project is aidd itself.

The panel's own start button runs `command` without `dataArguments`, so on the app's own data. A
Spernakit app keeps its own start and stop scripts there. Without a declaration the button runs the
`dev` script, but refuses one that serves only the frontend of an app that also has a `backend` or
`server` folder.

## Native agent shell boundary

The native agent's Bash tool inspects command text before execution. Its policy rejects recognized
home-directory references (`$HOME`/`$USERPROFILE`), environment dumps, destructive git commands
(including a forced push or a remote deletion), and paths it detects escaping the workspace. These are lexical checks, not an operating-system
filesystem sandbox.

The native agent's file tools also refuse a recognized credential file, such as `.env`, `.envrc`,
`.npmrc` or `~/.aidd/config.json`. Reading, editing and searching one returns a refusal, not its
contents, even when it is reached through a link, a wildcard or another Windows spelling of its
name, and a Bash command that names one as an argument is refused. Templates such as
`.env.example` stay readable, and `write_file` can still create or replace a credential file. The
boundary covers paths a command names. A program that finds files on its own isn't bounded by it,
and bounding what a running program opens is an open problem.

**Accepted limitation on Windows:** an interpreter invoked through the tool can construct paths
at runtime and access files outside the workspace, including through the inherited home directory.
Filtering environment variables does not remove the real `HOME` and `USERPROFILE` runtime values.
The interpreter escape remains unresolved and is recorded as an accepted risk, not a fixed or
dismissed finding. Treat native shell execution as trusted code running with your account's
permissions. Recipe shell steps use the separate starting-directory check described above;
external backend CLIs use their own permission controls, not this native policy.

## Agent backends and network

aidd runs whatever backend you choose:

- **External CLIs** (`claude`, `cline`, `opencode`, `kilo`, `codex`, `grok`): aidd spawns the tool
  you installed and authenticated. That tool's own network activity is outside aidd's control.
- **Native backend:** aidd makes the model calls itself, as direct HTTPS requests to the
  OpenAI-compatible provider you configure (e.g. Zhipu, xAI, a local Ollama). Your API key comes from
  your config or environment and is sent only in the request's auth header, never logged or printed.

Model-provider calls are one source of network egress. Isolated audit setup also runs the
project's frozen Bun install, which can contact package registries and download sources and execute
lifecycle scripts with the account's permissions. Agent and recipe shell commands can make their
own network requests. Creating a project
from a GitHub repo additionally runs `git clone --depth 1` against the source you named; the
built-in Spernakit template runs a full `git clone` of `web.spernakitTemplateRepo` the first time
and whenever its repo or ref changes, unless `web.spernakitInitScript` points at a local checkout,
which it uses instead; and a `web.templates` entry runs its own `initCommand`,
which may make its own requests. Each happens only at your request, when you ask for that
project. The optional Telegram bridge, if
you enable it, sends director-chat messages to the Telegram API you configured. The optional
CodeRabbit skill (`coderabbit`) is opt-in per launch: when **you** run it, the agent invokes the
CodeRabbit CLI (which uploads the project's diff to CodeRabbit's cloud service for review) — a
tool you installed and authenticated yourself; see [coderabbit.md](./coderabbit.md). aidd records
invocation telemetry (token counts, durations, outcomes) for its usage dashboard, but that data
**stays in your local database**. There is **no external telemetry, no analytics, and no "phone
home"** anywhere in aidd.

Alongside that telemetry, the panel keeps two rows in its own `settings` table, so a report can
tell a real zero from missing history:

- **`telemetry.coveredSince`** is the instant from which recorded launches are complete. It only
  moves forward. A project purge, the one-year age prune, and a launch whose telemetry row failed
  to record each move it strictly past the newest launch they could have lost.
- **`telemetry.sessionOpen`** is set while the panel runs. A graceful stop (`bun run stop`)
  removes it once recording has drained with no gap left unrecorded. If the panel finds it at the
  next start, because the last process crashed or was killed, it moves `telemetry.coveredSince` to
  that start.

What the database can't hold goes to `data/telemetry-gaps.journal`: a gap whose
`telemetry.coveredSince` write failed, and, from just before a graceful stop removes
`telemetry.sessionOpen`, an entry for every launch recorded after it, written before that
launch's row. The next start moves `telemetry.coveredSince` past every gap in it, or to that start
when the file can't be read, and the running panel applies any line added since it started. Only
a gap that both the database and the journal fail to take is lost; the panel logs it.

`GET /api/v1/telemetry/resources` returns both the boundary it trusts, as `coveredSince` (null
while coverage is unknown), and the `windowStart` it applied. A window's counts are complete only
when `coveredSince` is at or before `windowStart`. The `catalog-usage` skill reads these.

So after upgrading, a window reads unknown until it starts after the boundary that first start
set: for the default 90-day window, that is 90 days after upgrading. A crash, a stop that could
not finish cleanly, or a purge moves the boundary again, with the same wait.

## Stopping a run

- **CLI:** press `Ctrl+C`. aidd writes `<project>/.aidd/.stop`, finishes the current iteration, and
  exits cleanly. The stop file is cleared at the start of the next run.
- **Web:** use the **Stop** control on the run; the same stop mechanism applies.
- **Kill** ends a run at once. aidd signals a process only when its start time shows it's still the
  one it started. If the run can't be confirmed as ended, Kill says so, the run stays listed as
  running, and its stop request stays in place. In two cases aidd signals nothing, marks the run as
  ended and leaves the stop request: a run that has stopped reporting in and has no start time to
  compare, and a run in its first seconds, before its process number is recorded.

After each agent session, and on Kill, aidd also stops programs the run left behind, such as a
test server. It can't do that when aidd itself was ended from outside, or with a backend that runs
inside aidd and has no process of its own. It stops a program only with proof that it belongs to
the run: its parent is already known to belong, and it started no earlier than that parent.
Anything it can't prove is left running, and each stop is logged with the program's name and
number.

A script that aidd stops completely doesn't go on to its next command. On Linux and macOS, aidd first
pauses every process it can confirm as part of the task, then stops them. On Windows it stops the
script before the command the script waits for. There are two exceptions:

- **The stop is only partly successful.** A process that can't be confirmed or stopped is left
  running, not paused, and a script among them can go on. aidd doesn't report such a stop as
  complete.
- **aidd itself is ended during the stop.** On Linux and macOS, a process can then stay paused. Find
  out which one it is before you act: `ps -eo pid,stat,args` lists paused processes with a `T`.
  `kill -KILL <number>` ends it. `kill -CONT <number>` lets it run on, and a script then goes on
  to its next command.

## What aidd does not do

- It does not provide an operating-system filesystem sandbox for native-agent or recipe shell
  commands. Configured roots and write allowlists do not replace host permissions.
- It does not overwrite your files when it scaffolds a project or copies your shared files. Bundled
  starter files are only added where they are missing, and a shared file replaces only aidd's own
  unchanged copy, as described above.
- It does not require manual approval for every commit. Agent instructions, completion recovery,
  the run metadata commit and a coding worktree's merge-back can produce commits during a run.
- It does not send telemetry or usage analytics to us or a third party. Its usage telemetry stays
  local. Outbound content goes only through actions described above: the model provider and
  optional Telegram bridge you configure, a source repository you ask aidd to clone, dependency
  setup and shell commands, or the opt-in CodeRabbit CLI review whose diff upload is disclosed
  before use.
- On uninstall, deleting the aidd checkout leaves every project's `.aidd/` untouched (see the
  [deployment guide](./deployment.md#uninstall)).
