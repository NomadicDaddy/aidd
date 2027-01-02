# Changelog

All notable public aidd releases are documented here.

## [Unreleased]

## [3.16.0] - 2027-01-01

### Changed

- The upgrade guide for Spernakit apps (`spernakit-template-upgrade`) says to look at the gate's cache inputs for steps that a changed file can affect, and to name the template's new regression cases that an app doesn't have yet.

### Fixed

- A run that corrects one of a project's test scenarios no longer costs the project the rest of its work on them.
    - When a run changes or removes a scenario in `.aidd/testing-scenarios.md` without listing it with its reason, aidd puts back only that scenario. The run's new scenarios, and its changes to others that are listed, stay. Until now aidd put the whole earlier file back.
    - When the scenarios can't be told apart safely, for example after a renumbering, the whole earlier file still goes back, and the run's other changes to it are undone too. The run's summary says which of the two happened, lists the scenarios that were changed or removed without a listed reason, and names the file that keeps the run's version. When the run deleted the file, aidd restores it, and there is no version of the run to keep.
    - Every run is now told the exact form of that list before it writes. Before, only the `testing-scenarios` skill and the next iteration named it.
    - A changelog entry of the run that writes about scenarios gets a line saying what was put back, so it no longer claims a correction that was undone.
- Improved credential redaction in logs, run records and session reports for malformed `Authorization` headers, headers without a token, and repeated `Bearer` prefixes.
- A run that ended without a word no longer shows as running when its heartbeat file is gone and its process number now belongs to another program. Where the run's start time was recorded and the program's can be read, the panel compares the two and ends the run with that reason, so its project is free again. The other program isn't touched.
- More credentials are hidden in logs, run records and session reports.
    - More values in quotes that contain spaces are hidden as a whole. Until now only the part before the first space was.
    - A `cookie` or `set-cookie` field is hidden in JSON, too.
    - Names in camel case such as `clientSecret` and `dbPassword` are recognized, and so are `passphrase` and `private_key`.
- aidd reports a type check, build or format that fails quietly in a run wherever its result can be told.
    - When such a check's output went to a file, was shortened or was only counted, as in `bunx tsc --noEmit | tail -2`, and its own result can't be told, aidd records no result for it. Until now it could read "passed", or take back an earlier failure. An exit status printed right after the check, as in `bun run typecheck > types.log; echo "exit: $?"`, counts as its result.
    - A check whose own failure is in the output reads "check failed" even when a later step of the same line passed.
    - A line that runs two checks now gives a result for each one whose result can be told. Until now only the first was read.
- When a backend supplies a reason for a failed run, the panel shows it, for example `API error (status 402 Payment Required)`. The panel redacts recognized credentials, shortens long messages and keeps a reason it already supplied.
- A held run whose commits are all in its target branch already, because a later run built on them, can be closed. `aidd land` refused it until now, and the only way out was to remove aidd's guards by hand.
    - The check says that nothing is left to land and prints the flags. With `--apply`, aidd records the run as already in its target branch, which doesn't move, and removes the run's worktree and branch under the same conditions as after a landing.
    - The hold stays when its worktree has uncommitted source, when its branch or the target branch has moved since the check, when an aidd run is active, or when only another branch has the commits.
    - A hold now records its target branch. For an older one, name it with `--already-in refs/heads/<branch>`.
- When the cleanup after `aidd land` was interrupted, the next `--apply` finishes it only while the branch it landed on still has the work. Somebody may have reset that branch in between, and the run's own branch is then the last one with it.

### Correction to earlier notes

- The known issues of 3.14.0 and 3.15.0 said that aidd drops two events that Codex prints on one line. That was wrong: aidd read both events. Only the saved log sometimes lost the line break between them, and 3.15.0 repaired that.
- They also said that a run's summary can list a failed command as blocking although a later one in the same run fixed it. That was repaired in 3.13.0.

### Known issues

Known at this release, which covers everything since 3.15.0:

- Still open from 3.6.0: the native agent's tools can run executable code that reaches outside the bash workspace boundary. Closing it needs a boundary that the operating system enforces, and that work is put off to a later version.
- No audit of aidd's own code was rerun for this release, so aidd has no current audit report on itself.
- Since 3.15.0 all real runs in projects, 103 when this was written, used Claude Code. Codex had its last one on December 26, and one more round in a small test project on December 31. The native backend and LM Studio had theirs before that, and Grok, Cline, KiloCode, OpenCode, Ollama and OpenAI had none since 3.10.7. For all backends but Claude Code, this release relies on aidd's automatic tests.
- **A run can be recorded as failed, with exit 72, although Codex got over a lost connection and finished its work.** We saw it once, on December 12: aidd took Codex's notice `Reconnecting... 1/5` for the end of the session. Look at the run's output before you start the same work again. A fix is planned for 3.17.
- **A credential in a line with unusual, nested quotes can stay readable in part.** In a test with 3.7 million made-up lines, 289 show something that 3.15.0 hid. We know no program that writes such a line, but we haven't proven there is none. A list behind `"set-cookie"` stays readable, too, in text that isn't valid JSON.
- The panel's Start button starts a declared app without its data-folder arguments. An app whose command needs them, for example because it refuses to start without a folder, can't be started with the button. Runs aren't affected.
- A format check that the same command line repairs, as in `prettier --check . || prettier --write .`, reads "failed". Two checks in one command line that each print their own exit status, as in `bun run typecheck > a.log; echo "TYPES_EXIT=$?"; bun run build > b.log; echo "BUILD_EXIT=$?"`, get no result.
- aidd can miss a question to you that speaks of a reply as a thing, such as "we need a reply to continue". The run then ends as finished, and only its report shows the question.
- When the project has changed since held work was built, the session's page can't bring the work up to date. An agent has to do that and test it again before it can land. Your answers on the page stay.
- Held work with changes that were never committed can't be sent back or landed from its page. The page names the files, and somebody has to commit or remove them in the copy first.
- On Windows, a run that gets your points can fail to start when your points are long and the review it is given is full of quotation marks, because the command line gets too long. The work and your points are kept.
- The session's page can say that held work is behind the project although the project has all of it. Landing it from the page then closes it.
- Faults that were there before and are planned for later versions:
    - In a project that doesn't ignore `.aidd/active-runs/`, an agent's `git add --all` can stop with "No such file or directory", and its commit doesn't happen, because aidd writes short-lived files there during a run. Adding that folder to `.gitignore` helps.
    - When several runs start at once, the first lines of a queued run's transcript can be lost.
    - After a restart of the computer, the panel can take another program for an app it had started, and then doesn't start that app again.
    - After the access token is changed, an open panel page can receive each live update twice until it is reloaded.
    - Director chat and aidd's other direct AI calls ignore a provider's `stream` and `streamIdleTimeoutMs` settings.
    - A reasoning effort that the chosen model doesn't support is sent as it is, and the provider may refuse it.
    - An audit works in its own copy of the project, but the commands it runs can still write to a full path outside that copy.
    - An audit that ends abnormally can leave its copy of the project and the programs it started there. They have to be stopped and deleted by hand.
    - A run's summary can be lost when the last line of the project's run history doesn't end with a line break, for example because it was cut off.
    - An audit run can stop before all its audits are done when a finished audit's closing words sound like a question to you, such as "This needs your decision". The session goes on with its later steps all the same. The run's summary says how many audits are done.
    - aidd refuses an audit's whole report when one of its findings lacks the line that says how it was verified. After two refused tries it leaves that audit out. The run's log names the findings.
    - A run that did its work but left out its result line is described as "usually a self-abort before doing work".
    - When a recipe calls another one that stopped for a person's decision, a retry starts the called recipe again from its first step.
    - The panel can show an old state after a change. For up to 30 seconds that is a feature's details after you save it, and a recipe after "Reload recipes"; an editor opened in that time can start from the old text. The project list can stay old after a change to milestones, reports or interview answers until it refreshes.
    - When a recipe can't be loaded, its page shows an empty editor instead of an error.
    - The Runs page can write its filter into the address of the page you just opened, and replace that page's own.
    - An idle timeout for a single CLI that equals the shared value is stored as fixed. When the shared value changes later, that CLI doesn't follow, and Settings doesn't say so.
    - The Milestones view and the project list count finished features by different rules, so the same project can show two numbers. The hidden Spernakit template is counted in some places and not in others.
    - The last lines of a run's live output can be missing in the panel when the run ends. The saved transcript has them.
    - The panel's access log records a missing frontend asset as a success (200).
    - While a run waits because z.ai's weekly limit is used up, the panel shows it as running. Only its log says that it waits; after an hour the run ends.
    - A run that leaves an unreadable `roadmap.json` still counts as completed. Only a note in its summary says so.
    - The Director can rank a critical audit finding below routine interface work, and leave it out of its suggestions.
    - When the panel starts after a pause, it tries two overdue scheduled tasks for the same project at once. If the first has made the project busy, the later one is skipped and never runs. The task's history shows it as skipped.
    - A project disappears from the project list, without a message, when its `.aidd/.artifacts-check.json` exists but can't be read.
    - The project list and a project's own page can show a different artifact health, because the list uses the last saved check.
    - In a project that tracks `.aidd` in Git, a file the panel writes under `.aidd/runtime/` can make the project's own format check fail. Adding that folder to `.prettierignore` helps.
    - A project card can leave out the ports of a project that has fixed ones. It then looks the same as for a project without any.
    - A folder with an empty or leftover `.aidd` folder in it is listed as a project. Opening it there writes a small check file into that folder.
- About 50 smaller points are open too, in layout, wording, speed and code structure. The highest rating among them is medium; most have no rating, and each was read before it was counted here.

## [3.15.0] - 2026-12-31

### Added

- A project can declare how its app is started, in `.aidd/app.json`: the command, its port, the arguments that point it at a data folder, and a committed folder of synthetic data. When no app is running, a run may then start exactly that command on a fresh copy of that data, check the UI, and stop it. Until now a run in such a project was told nothing about its app, so its agent either guessed a command from a README or parked the record.
    - `aidd records app --project-dir <dir> --from <file>` checks the declaration and prints what it would write. Running it again with `--apply` and the `--expect` flags it printed files it.
    - The iteration's record names the server under `verificationServer`: the command, port, data folder, and whether the agent or aidd stopped it. A start whose server never answered is recorded as `never seen answering`, not as a live check.
    - **Without a declaration and without a configured port, a run no longer starts a server for a live check.** It is told that live verification is blocked and why, and a record that needs one is parked as `blocked`. The same holds when the declaration isn't valid (a configured port is not used in its place), or when its fixture is missing or not committed.
    - The panel's start button starts a declared app by its command instead of `bun run dev`, on the app's own data. An app built from Spernakit keeps its own start and stop scripts there. The panel doesn't start a declared app for a run: the run does that itself, on the copy. A `dev` script that serves only the frontend of an app with a `backend` or `server` folder is refused, with a message that asks for a declaration.
    - The command has to run the checkout's own code. An app that runs from a built image needs a script that builds it first.
    - One run at a time may start the app on its port. A server another run started, or one left running, is not taken for the project's app: the live check is blocked until it is stopped.
    - A run started from a terminal now finds the app's configured port too, as one started from the panel already did, and a run on aidd itself finds the panel. **Nothing starts the app for such a run.** If it isn't running, the run is told that you have to start it first, and a record that needs a live check is parked.
    - Only a run that can owe a live check may start the app: a coding, todo, triumvirate or validate run. An audit or a directive run uses an app that already answers. When a declared app isn't running, it is told nothing about it, unless the panel tried to start the app and couldn't.

- The page of a session that holds its work now asks what you have to judge. It shows what the review found wrong, what only you can say, and a few things with pictures, at most seven at first. You answer each with "Good" or "Something is wrong", a fault with "Fine as it is" or "Has to be fixed", and can add points of your own. Everything else, the old report included, stands in folds below.
    - Your answers stay in your browser, for exactly this version of the work, until you send points back. When the work changes, the page starts anew and shows what you said about the version before.
    - It also says when the run stopped halfway, when a question has to be answered first, when a commit names an AI as co-author, when changes were left unsaved, and what to do once the work has landed. Without a list it asks one question: "Does it do what you asked?"
    - The Dashboard and the Runs page lead there with "Look at it", also for a run that failed or was stopped and left work: it now reads "Stopped halfway" there. So does each task under "Waiting Approval" whose work a session holds; before, it only named a branch. A session that holds the work of one task goes by that task's title instead of the recipe's name, and the search on the Runs page finds it.

- "Send back" on that page hands the points you wrote to a new run, which goes on in the same separate copy. It works on those points and nothing else, reviews and documents the result, and has to answer each point: what is different now, with a picture or log, or why nothing was changed.
    - Meanwhile the page says "Working on your points". Afterward it asks about those points, with what you wrote, what became of it, and the pictures or logs that show it. What you called good isn't asked again, unless the review now finds a fault there. The address of the first look leads on to the newest one.
    - It sends exactly the version the page shows. If the work has changed or landed, another run is at work, or changes in the copy weren't saved, nothing starts, and what you typed stays on the page. Of two sent at the same moment, or one sent while the work lands, only one counts.
    - If the run fails, the work and your points are kept, and you can send them again.
    - The new recipe `rework-after-a-look` does this. Its work is always held.

- When a run that holds its work stops because something is for you to decide, its page now asks that one question, with the answers the agent suggests and "Something else" for your own. "Send answer" starts a run that goes on with the task in the same copy, and then you get the whole work to look at. Until now you had to read the run's log and start a new run by hand.
    - While a question waits, nothing else can be sent and nothing can land. Points a run was still working on when it stopped to ask go on together with your answer.
    - It also asks when the run stopped before it had built anything. Your answer then starts the work, and the older page leads to the new one. If that run fails before it builds anything, its page says so, shows your earlier answer and asks again.
    - If the agent leaves no question of its own, the page asks with the reason the run gave.
    - A task that the work couldn't finish and parked is now in the list of what to look at too, with each of its criteria. The page no longer says that such a task closes when the work lands.

- "Land it" on that page lands the work and closes its task, so held work no longer needs a terminal. It lands exactly the version the page shows, with the checks of `aidd land`, and publishes nothing. Before it lands, it names the points you haven't looked at and what the review calls not met.
    - The button is off, with the reason, while another run works in the project, when the project has changed since the work was built, or when no branch is checked out there. When the other run ends, it comes back by itself. Unsaved changes, a question that waits, or a point you wrote keep the work from landing.
    - If nothing lands, the page says why in plain words. If the work lands and its task can't be closed, the page says so and "Try again" closes only the task.
    - `aidd land --complete --head SHA` closes the records of a landed hold from a terminal, in place of a hand-written `aidd records change`. `--json` prints any answer of `aidd land` as one line of JSON.

- A session that holds its work ends by listing what a person has to look at: each criterion as met, not met or for you to judge, with its pictures, the open findings, the test runs, and what to do once the work has landed. When the work changed other records, aidd keeps their texts from before and after, compares every field itself, and asks the step only for the reason. aidd checks the list against the records and saves it with the run's evidence for the exact commit it describes. A list that gives two findings or two tests the same name is faulty too. A faulty list is saved as its reasons, and the held work stays ready either way. The file also names the held commits that credit an AI, such as Claude, Codex or Copilot, as a co-author. All bundled recipes that build something and can hold have the step; it runs only when something is held.

### Changed

- In a session that holds its work, a skill step that only reads (`review-only`) and has `onFailure: continue` no longer ends the session when it fails. It is recorded as skipped, with the reason, as long as it left the held worktree untouched.
- aidd needs Bun 1.5.0 or newer; an install with an older one stops and names the version. A project scaffolded by aidd starts with the same version, and the DEPLOYMENT, DEVOPS, SPERNAKIT and TS_STANDARDS audits name it. The two smoke scripts and the audit benchmark now end with a failure when the command they run was stopped by a signal, where they could end as a success.
- A launch that names a record that can't be built now is refused at once, with the reason in one sentence. Until now the launch was accepted, a session, a run and often a worktree were made, and the run then ended with a count such as "1 feature(s) are dependency-blocked". The sentence says that the record doesn't exist, is finished, is parked and what it waits for, waits for other records (each with its status), or belongs to a later milestone than the active one. A deferred record waits for its owner to take it up again. A roadmap that can't be read or doesn't fit the records is named as the reason too.
    - This holds for a single coding run and for a recipe whose coding step names a record. A recipe is checked only when the first step that runs names the record; a later one is judged when its turn comes, since the steps before it may file or change the record. The launch form keeps what you entered and shows the sentence beside the record's field, or above the buttons when the recipe itself names the record. An automatic Director launch records it as skipped. A scheduled task is skipped if every project is skipped. If any project starts or fails to start, the refusals are listed with its errors.
    - `aidd --feature <id>` prints the same sentence and exits 0, as before for a run without work, but no longer writes a run summary for it.
    - If the record is blocked between the launch and the start, the run still ends without a model call, and its summary is the sentence.
    - A record can be named by its directory or by its id everywhere. `--feature` with an id that differed from the directory found nothing before.

- A finished pipeline session says what it is waiting for. Until now a session that parked its record, one whose work was held for review and one with nothing left to do all read "Completed". The Runs page, the session's report and a new Dashboard card, Recent Sessions, now show "Ready for your look", "Needs your answer", "Nothing to build" or "Done", with one sentence that says why: that the work is built and kept apart until somebody has looked at it, which record is parked and why, or which step failed. The Dashboard card shows everything that waits for you first, however old, then the newest others, and says so when it can't load the waiting ones. A question a session stopped to ask keeps it among the first for 14 days, unless another reason keeps it there longer. The first two are amber. Failed and stopped sessions keep their badges, and a stopped one now says at which step it stopped.
    - The outcome is worked out each time it is shown, so older sessions have one as well. A reason to wait goes by itself: held work once it has landed, a parked record once it was opened again, set aside, completed or removed. A session with no reason left counts as finished.
    - A session whose only failure is a run that stopped to ask a person (`needsPerson: true`) reads "Needs your answer", not "Failed". It has no record to look at, so it keeps that word after the answer.
    - An error a session or a step ended with is shown with keys and tokens hidden, also one the panel threw itself.
    - When a coding step with `skipRemainingOnNoWork` parks its record and changes nothing, the steps after it are skipped, with that as the reason. Until now they reviewed and documented older commits. A run that left commits, held work or uncommitted files still gets its review, remediation and documents.
    - A run with several iterations names every record it parked in its summary, unless a later iteration completed it. Until now it named only the last iteration's.
    - The session's `metrics.json` has `outcome` and `outcomeReason` once the session has ended, and `parkedRecords` when a run parked a record that still waits. A file written while the session runs has none of the three.
    - `metrics.json` is now replaced in one step, so a tool that reads it while a session runs doesn't find it empty or half-written. Only when Windows keeps refusing that, because another program has the file open, is it written in place as before.
    - Every run that a session starts carries `pipelineSessionId` in its `.aidd/active-runs` record and its line in `.aidd/runs.jsonl`, so other tools can tell which runs belong together. Entries without it stay valid.

- The shared files a run copies into a project, such as a workspace `AGENTS.md`, no longer show up there as changes. Until now they stood as untracked files in every project whose `.gitignore` didn't name them: `aidd land` refused a held run because of aidd's own copy, and `git add --all` would have committed private rules. aidd now names each copy in its block of the repository's `info/exclude` before it writes it.
    - aidd overwrites only a copy it made itself and nobody has changed since. Any other file at that path is neither overwritten nor hidden, a tracked one included. If it is untracked, the run names it in a warning.
    - **Copies from before this version count as yours,** because aidd has no record of making them. They are no longer updated, and each run warns about them, until you delete them once. The next run then copies the file again. The same goes for copies in a project folder that you rename or move later.
    - Where a rule such as `!AGENTS.md` shows the file to Git, or the exclude file can't be written, the file isn't copied, and the run says so.
    - All worktrees of a repository share that exclude file. If you have a file of your own at such a path in one of your worktrees, aidd doesn't hide it: it copies nothing to that path and removes its own unchanged copies there.
    - A file that a run writes itself at such a path isn't lost with the run's worktree. `git status` doesn't show it there, so aidd looks for it before it removes the worktree, and saves it on `refs/aidd/kept/<run id>` or keeps the worktree. The run can't commit it with a plain `git add AGENTS.md`: Git refuses that as ignored.

- `aidd records fold` refuses a new spec that drops something of the owner's. The text of `--spec-file` replaces the owner's whole spec, and until now only an empty one was refused: whoever passed only the new criteria deleted all the old ones, and the command reported success. That happened to two records in December, and both were restored. Now every numbered criterion of the old spec, and every paragraph around them, has to be in the new one, or the command names what is missing and writes nothing.
    - Renumbering, new line breaks and added criteria are fine. A criterion counts with its following lines and sub-points, so one that is reworded or loses a sub-point is missing.
    - `--replaces <number>` names a criterion you change or drop on purpose, by its old number, and can be given several times. `--replaces text` does the same for the text around the criteria, and `--replaces all` for the whole spec. The owner's fold note says what was replaced. A name that fits nothing that is missing is refused.
    - An owner without numbered criteria is compared as a whole.
    - A file for `--spec-file`, `--from` or `--patch` may start with a byte-order mark, which some editors add. Before, it hid criterion 1 from the check and made JSON unreadable.
    - The check and `--apply` both print how many criteria are kept, replaced and added.
    - The `consolidate-features` skill explains this. When a fold is refused over missing text, it adds the text, or names what it changed on purpose with `--replaces` and gives the reason in its report.

- A record that an agent parks because it couldn't do a check, or couldn't build it, is now `blocked`, not `waiting_approval`. Until now the prompts told the agent to set `waiting_approval` for both, so a record that waited for a browser or a server stood on the Dashboard as if a person had to approve it. `waiting_approval` is now only for a decision.
    - In a coding run aidd writes what the record waits for, and the agent's own explanation, into its `blockingContext`. The new park kind `blocked-work` stands for a record that something other than a check stopped.
    - When an agent parks a record itself, aidd keeps the status the agent set. A record left at `waiting_approval` keeps waiting for a person. That also holds when the agent claims the work is complete while saying that a required live check never ran. The claim is rejected either way, and a record with any other status becomes `blocked`.
    - The run's summary says which it was: "live verification blocked", "the agent could not finish it by itself" or "left for a person to decide". Until now it always said the first.
    - A `--validate` run sets `blocked` for finished code that it couldn't check while running.

- When a failed command line names only a different step in its output, aidd records no new result for the type check, build or format that ran in the same line. Until now a run read "check failed" for a green type check when only the test after it had failed, as in `bun run typecheck; bun run test`. An earlier pass of that check is taken back, and an earlier failure stays. The check is failed as before when its own failure is in the output, when the output names no step, or when the line runs nothing but the check. The other side of it: a check that fails without a message of its own can be missed when the output names only another step. The full gate (`smoke:qc`) is read as before, and runs already recorded keep the result they have.
    - A type check, build or format that failed and was repaired in the same step no longer reads "check failed". When the check runs again and the output neither gives a result nor shows a failure of that check, the earlier failure is taken back. It doesn't count as passed. Claude Code reports no exit code for a command that worked, so until now the first failure stood until the end. A later failure can be missed this way when its output went only to a file or was shortened before the error.
    - A type check, build or format counts only where a command of the line starts it: as a package script (`bun run build`) or as the tool itself (`bunx tsc`, `vite build`, `prettier`). A mere mention, as in `rg "vite build" build.log` or `bun run test -- --grep tsc`, had counted too, and could read "passed" or "check failed". A check started another way, such as from code inside `bun -e` or through `docker exec`, has no result. The full gate still counts wherever it is named.
    - A `cd` before the check, and a `tail`, `head` or `Select-Object` after it, no longer count as other steps of the line.
- A run that quotes somebody's words is no longer stopped by them. aidd reads an agent's closing text for two things: that a check never ran, and a question to you. It took quoted sentences for the agent's own, so a finished run whose text quoted "could not verify" was parked as `blocked`, and a review that quoted a question as an example ended its session before the remaining steps. aidd now leaves out what stands in quotation marks, inline code, a code block or a Markdown block quote.
    - The agent's own words beside a quotation still count, and so does its own note in the form of a block quote, such as `> [!WARNING]` or `> **Note:**`. An apostrophe or a quotation mark that is never closed hides nothing.
    - Two sentences that ended a session before its last steps no longer do: "leave the reply impossible to approve", in an app for mail, and "lists it as waiting for your decision". "Reply `yes` to approve" still counts. The other side of it: aidd can miss a request that speaks of a reply as a thing, such as "we need a reply to continue". The run then ends as finished, and only its report shows the request.
    - The same goes for a record that an agent parks as `blocked`: a quoted sentence no longer makes it look as if a check is what it waits for.
    - When a report that the agent returns with its result really says that a required check did not run, the `blockingContext` shows that line. Until now it showed the start of the raw result.

- The upgrade guide for Spernakit apps (`spernakit-template-upgrade`) uses the fast gate while fixing and the whole gate once, on the exact commit that will be merged. The fleet list is brought up to date before the upgrade commit, and delivered smokestack files that aren't committed yet are checked and committed by themselves first. `bun install` runs once the manifests, scripts and dependency patches are all in place.

- The panel's pages may be larger in total: the limit is now the size measured for this release plus 10 percent, which is 3,139 KB of JavaScript and 165 KB of CSS, before compression. Until now the limit for JavaScript was its exact size on December 19, and the new pages for held work went past it. The limit for what loads first is unchanged.

### Fixed

- aidd flushes a record, a run note or a lease claim to the disk before it renames the new file into place. Until now it didn't wait for that. After a laptop lost its power, a run's note in `.aidd/active-runs/` had its full size and only null bytes, and `aidd records` refused in that project, since a note it can't read counts as a run that still goes. Files that are written in place, such as run logs, are saved as before.
- A run is no longer booked as failed because its heartbeat file is missing for a moment. The panel took one listing of `.aidd/active-runs` without the file as proof that the run was gone. A run that was still working then ended its session as failed, and the review and changelog steps never started. Now the run stays running while its process lives, and its real end is recorded.
    - A run whose file and process are both gone is still booked as failed, with the same reason, after one more look for the file. A run without a recorded process id gets two minutes for the file to come back.
    - The panel's log says once for how long the file was missing, when it is back or when the run has ended.
    - A panel that starts while the file is missing watches the run's project, so the run and its live log are followed again once the file is back. A run that is gone by then keeps the reason that shows it in the history.
    - A heartbeat file that is there but can't be read at the moment no longer counts as missing when the panel starts or looks for runs left behind. If the panel can't write the end of a run that is gone, it tries again at the next look. Both now look for the file twice before they call it missing.
    - The same holds for a run whose real end was read before its file went, but couldn't be written at once. The look for runs left behind no longer books it as failed in between, so its real result is kept.

- When aidd hides the token of an `Authorization` header, the text after it stays in the log. In a line of JSON without spaces, everything up to the next space went missing with the token, such as `","done":true}`. The hidden value now ends at the quote that closes it, also when the quotes are escaped, or at a line break written as `\n` or `\r\n`, whole or in a stream (record hidden-tokens-keep-the-text-after-them).
    - A `Bearer` token that contains `+`, `/`, `~` or `=` is now hidden to its end. Until now part of one could be shown in a run's live log and transcript, when the line around it was long and had no spaces.
    - Credentials that stand close together are masked more reliably when log output arrives in pieces. The live log may hold up to 16,384 characters without a space, up from 256.
    - A line of JSON in which something was hidden keeps its line break, so the next line no longer runs into it.

- aidd now hides the credential in an `Authorization` or `Proxy-Authorization` header after any of the usual schemes, in any letter case, in run logs, transcripts and the live console. Until now only `Bearer` in exactly that spelling was covered: `Authorization: Basic <value>` and `authorization: bearer <value>` left the value readable. Every earlier version has this gap, so look through such files before you share them (record remediation-20261229-credentials-shown-beside-their-scheme).
    - The schemes are Basic, Bearer, Digest, Token, ApiKey, Negotiate, NTLM and AWS4-HMAC-SHA256. After a scheme aidd doesn't know, the next word is hidden when it looks like a credential. When named parts such as `response="..."` follow the scheme, everything to the end of the header is hidden.
    - A value in the next quoted part is hidden too: in a shell command, in a list of arguments and in code such as `setHeader("Authorization", "Basic <value>")`.
    - The password in `curl -u name:<password>` is hidden, also with `--user`, `-U` and `--proxy-user`. The name stays readable.
    - A key right after a line break written as `\n`, such as `\ntoken=<value>`, is hidden.
    - An ordinary sentence such as `Authorization: Basic auth is not supported` can lose the scheme and the word after it.
    - Where the quotes around such a header don't pair up, the rest of the line can be hidden too.
    - **aidd can't recognize every way to write a credential.** A header whose name and value stand in separate fields stays readable, for example `{"name":"Authorization","value":"Basic <value>"}` in a HAR file, and so does `"Authorization" => "Basic <value>"`.

### Known issues

Known at this release, which covers everything since 3.14.0:

- Still open from 3.6.0: the native agent's tools can run executable code that reaches outside the bash workspace boundary. Closing it needs a boundary that the operating system enforces, and that work is put off to a later version.
- No audit of aidd's own code was rerun for this release, so aidd has no current audit report on itself.
- Since 3.14.0 all real runs in projects, 423 when this was written, used Claude Code. Codex had its last one on December 26, and one more round in a small test project on December 31: a question, its answer, and a point sent back. The native backend and LM Studio had theirs before that, and Grok, Cline, KiloCode, OpenCode, Ollama and OpenAI had none since 3.10.7. For all backends but Claude Code, this release relies on aidd's automatic tests.
- **A credential in a line whose quotes don't match can stay readable in part.** 3.14.0 hid everything after `Authorization:` up to the next space, with the ordinary text behind it. aidd now stops at the quote or the written line break that ends the credential. Where the quotes don't match, a part of the credential can be behind that mark. We know no program that writes such a line, but we haven't proven there is none.
- Three more layouts keep a secret readable in logs, transcripts and the live console, as in 3.14.0: a value in quotes that has a space in it, from the space on; a field named `cookie` in JSON; and a key such as `clientSecret`, written without a separator, or named `passphrase` or `private_key`. Look through such files before you share them.
- The panel's Start button starts a declared app without its data-folder arguments. An app whose command needs them, for example because it refuses to start without a folder, can't be started with the button. Runs aren't affected.
- When a run ended without a word, its heartbeat file is gone and Windows has given its process number to another program, the panel goes on showing the run as running until that program ends.
- aidd can miss a failed type check, build or format. That happens when the check fails without a message of its own and the output names only another step of the same command line, or when its output went only to a file or was shortened. A project's full gate is read as before.
- aidd can miss a question to you that speaks of a reply as a thing, such as "we need a reply to continue". The run then ends as finished, and only its report shows the question.
- When the project has changed since held work was built, the session's page can't bring the work up to date. An agent has to do that and test it again before it can land. Your answers on the page stay.
- Held work with changes that were never committed can't be sent back or landed from its page. The page names the files, and somebody has to commit or remove them in the copy first.
- On Windows, a run that gets your points can fail to start when your points are long and the review it is given is full of quotation marks, because the command line gets too long. The work and your points are kept.
- When a run corrects or removes a test scenario without noting it in the form that aidd expects, aidd puts the whole scenario file back, and the new scenarios of that run go with it. The run's instructions don't name that form beforehand. The run's summary says what happened. The run's own version of the file stays in `.aidd/reports/artifact-refresh/`, unless the run had deleted the file. In two projects this happened 17 times.
- Faults that were there before and are planned for later versions:
    - When several runs start at once, the first lines of a queued run's transcript can be lost.
    - When a backend stops a run with an error, such as a used-up balance, the Runs page can show the failure without the reason. It stands in the run's output.
    - A held run whose commits have already reached the main branch another way can't be closed with `aidd land`.
    - After a restart of the computer, the panel can take another program for an app it had started, and then doesn't start that app again.
    - After the access token is changed, an open panel page can receive each live update twice until it is reloaded.
    - Director chat and aidd's other direct AI calls ignore a provider's `stream` and `streamIdleTimeoutMs` settings.
    - A reasoning effort that the chosen model doesn't support is sent as it is, and the provider may refuse it.
    - An audit works in its own copy of the project, but the commands it runs can still write to a full path outside that copy.
    - An audit that ends abnormally can leave its copy of the project and the programs it started there. They have to be stopped and deleted by hand.
    - A run's summary can be lost when the last line of the project's run history doesn't end with a line break, for example because it was cut off.
    - A run that did its work but left out its result line is described as "usually a self-abort before doing work".
    - When a recipe calls another one that stopped for a person's decision, a retry starts the called recipe again from its first step.
    - The panel can show an old state after a change. For up to 30 seconds that is a feature's details after you save it, and a recipe after "Reload recipes"; an editor opened in that time can start from the old text. The project list can stay old after a change to milestones, reports or interview answers until it refreshes.
    - When a recipe can't be loaded, its page shows an empty editor instead of an error.
    - The Runs page can write its filter into the address of the page you just opened, and replace that page's own.
    - An idle timeout for a single CLI that equals the shared value is stored as fixed. When the shared value changes later, that CLI doesn't follow, and Settings doesn't say so.
    - The Milestones view and the project list count finished features by different rules, so the same project can show two numbers. The hidden Spernakit template is counted in some places and not in others.
    - The last lines of a run's live output can be missing in the panel when the run ends. The saved transcript has them.
    - The panel's access log records a missing frontend asset as a success (200).
    - Codex sometimes prints two events on one line. aidd then drops both, so a run's record can lack a command's result, an error or the token counts. The transcript still shows them.
    - While a run waits because z.ai's weekly limit is used up, the panel shows it as running. Only its log says that it waits; after an hour the run ends.
    - A run that leaves an unreadable `roadmap.json` still counts as completed. Only a note in its summary says so.
    - A run's summary can list a failed command as blocking although a later one in the same run fixed it.
    - The Director can rank a critical audit finding below routine interface work, and leave it out of its suggestions.
    - When the panel starts after a pause, it tries two overdue scheduled tasks for the same project at once. If the first has made the project busy, the later one is skipped and never runs. The task's history shows it as skipped.
    - A project disappears from the project list, without a message, when its `.aidd/.artifacts-check.json` exists but can't be read.
    - The project list and a project's own page can show a different artifact health, because the list uses the last saved check.
    - In a project that tracks `.aidd` in Git, a file the panel writes under `.aidd/runtime/` can make the project's own format check fail. Adding that folder to `.prettierignore` helps.
    - A project card can leave out the ports of a project that has fixed ones. It then looks the same as for a project without any.
    - A folder with an empty or leftover `.aidd` folder in it is listed as a project. Opening it there writes a small check file into that folder.
- About 50 smaller points are open too, in layout, wording, speed and code structure. The highest rating among them is medium; most have no rating, and each was read before it was counted here.

## [3.14.0] - 2026-12-27

### Changed

- All 46 audit definitions are brought up to date as of 2026-12-26. Each was read in full and compared with the current code of aidd and Spernakit, today's package versions and the official documentation. An audit run before this describes the older rules, so its result can differ from a new one.
    - **Rules that led to wrong findings are corrected.** Examples: DATABASE applies rollback and compatibility rules only to released apps, TESTING no longer asks for speed measurements from a production build, LOGIC no longer forbids hand-written memoization where the React compiler doesn't run, and CONVEX has the real time limit of 1 second for queries and mutations.
    - **Searches and examples that found nothing or didn't work are replaced,** for example in CONVEX, WEB_DESIGN_GUIDELINES, SECURITY and SPERNAKIT.
    - **New checks for faults that came up since October.** Among them are a local address compiled into a published site, a failed reading shown as empty or healthy, a control that offers what the server always refuses, and an AI answer that was cut off or withheld but used as finished.
    - **SECURITY follows the OWASP Top 10 of 2025** and the current NIST rules for passwords.
    - CODE_QUALITY, ASSERTIONS and COMPOSITION_PATTERNS name the gate that the project's own rules require for ordinary work, in place of the full `smoke:qc`.
    - SECURITY was measured again with three runs against its planted faults: precision 1.00 and recall 1.00, as in October. The scorer now accepts a bare line number when the finding names only the relevant source file and every cited line is inside the function.
- The audits UI_PARITY, CONVEX and MOBILE can now answer that they don't apply to a project: no reference configured, not a Convex app, or no mobile app. Until now that counted as "could not run", so every `--audit-all` ran them again. A reference that is configured but can't be read still counts as "could not run". After adding a reference, start UI_PARITY by name.
- The starter project's frontend lint refuses `hsl(var(--token))`. A theme token should hold a complete color, and `hsl()` around a complete color is invalid CSS, which a browser drops without a word. aidd's own frontend has the same rule.
- A completed record can say that it shipped nothing. When only checks, tests or development tooling changed, the project gets no new version, and `--check-features` and the Milestones tab still asked for one if the record's milestone was above the app's version. `aidd records close --ships-nothing "<why>"` now writes the reason into the record as `shipsNothing`, and the warning is gone. A record can't carry both this and a `shippedVersion`.
- aidd's notes no longer point to copies that may be gone. `aidd records` copies each file before it changes it, so a failed change can be undone, and the note about a fold or a shortened history then said the original was archived there. A project that cleans up `.aidd/reports` had removed most of them. Such a note now gives only the original's sha256 and says where the requirements are, and `--check-features` warns when a record's notes still name such a copy under `.aidd/reports/records/` or `.aidd/reports/consolidation/` that isn't there. In an app built from Spernakit it leaves out the template's own records, which only the template can correct.

### Fixed

- The native agent's `write_file` and `edit_file` no longer write into the `.git` folder of the repository they work in. They refused only another repository's, so an agent could place a Git hook there that ran at the next commit, outside aidd's checks for commands. The refusal covers what these two tools write themselves, in a linked worktree too, where it includes the Git folder behind it, and it holds for links and other spellings of the path. The `bash` tool's check before a command starts now recognizes more spellings of that path; it remains a check of the command's text. A run without a project can't write into its own repository's `.git` with the two file tools either.
- When aidd stops a script completely, the script no longer goes on to its next command. aidd stopped the command a script was waiting for before the script itself, so in `sleep 60; rm -rf build`, stopped during the sleep, `rm` could run. That happened in most of 50 trial stops on Linux, and once in 50 on Windows, where 3.13.0's notes didn't expect it. On Linux and macOS aidd now first pauses every process it can confirm as part of the task; on Windows it stops the script before the command. In 150 trial stops on each, no script went on. macOS uses the same code as Linux and wasn't tried. A process aidd can't confirm or can't stop is still left running and reported.
- An answer that the AI provider didn't finish is no longer used as a finished one, by the native agent, Director chat and aidd's other direct AI calls. aidd knew two such endings and now accepts only those its five direct providers use for a finished answer, or none at all, as some local servers send. New are Z.ai's three: the answer was withheld, the conversation ran out of room, or a network error came up. Each is named in the message, and an ending aidd doesn't know counts as unfinished. The native agent also no longer runs tool calls from an answer that was cut off; it asks for the rest, up to three times as before.
- aidd now also hides five more kinds of tokens in logs, transcripts and live output when they stand in plain text: Slack, GitLab, npm and Google OAuth tokens, and JWTs. Under a secret field name they were hidden already. As a provider address, aidd now also refuses the two IPv6 addresses at which Google Cloud and Oracle Cloud hand a machine its credentials.
- Fixed a streaming redaction bug that could leave recognized credentials readable in run logs and dependency audit evidence. A finished credential could be split while the text was written, for example inside a long line without spaces. The fix also covers later cookies in a long cookie header. Every version from 3.0.0 to 3.13.0 has this bug, so look through such files from those versions before you share them.
- A shell command or hook in a pipeline no longer starts when aidd receives Stop before its launch. There was a short gap between aidd's last check for a stop and the launch, in which Stop found nothing to end: the command then ran to its own end while the session stayed in "stopping". aidd now checks once more directly before the launch. A command or hook that never starts is recorded as stopped. When Stop prevents a hook that runs after a step, the finished step keeps its own result.
- The push guard that aidd installs in a guarded project no longer refuses a push by chance (smokestack 1.6.2). A push from a person's own shell could stop with "Broken pipe", although no check had objected. In tests on Linux that happened to 23 of 337 pushes; on Windows it hasn't been seen. Pushing again usually worked, and nothing slipped through. A project guarded earlier keeps the hook it has.

### Known issues

Known at this release, which covers everything since 3.13.0:

- Still open from 3.6.0: the native agent's tools can run executable code that reaches outside the bash workspace boundary. Closing it needs a boundary that the operating system enforces, and that work is put off to a later version.
- No audit of aidd's own code was rerun for this release, so aidd has no current audit report on itself. The three SECURITY runs mentioned above measured the audit, not aidd.
- Since 3.13.0 only Claude Code had real runs. Codex had its last one on December 26, the day before 3.13.0 came out, and the native backend and LM Studio had theirs before that. Grok, Cline, KiloCode, OpenCode, Ollama and OpenAI had no real run since 3.10.7. For all backends but Claude Code, this release relies on aidd's automatic tests.
- Faults that were there before and are planned for later versions:
    - When several runs start at once, the first lines of a queued run's transcript can be lost.
    - When a backend stops a run with an error, such as a used-up balance, the Runs page can show the failure without the reason. It stands in the run's output.
    - A held run whose commits have already reached the main branch another way can't be closed with `aidd land`.
    - After a restart of the computer, the panel can take another program for an app it had started, and then doesn't start that app again.
    - After the access token is changed, an open panel page can receive each live update twice until it is reloaded.
    - Director chat and aidd's other direct AI calls ignore a provider's `stream` and `streamIdleTimeoutMs` settings.
    - A reasoning effort that the chosen model doesn't support is sent as it is, and the provider may refuse it.
    - An audit works in its own copy of the project, but the commands it runs can still write to a full path outside that copy.
    - An audit that ends abnormally can leave its copy of the project and the programs it started there. They have to be stopped and deleted by hand.
    - A run's summary can be lost when the last line of the project's run history doesn't end with a line break, for example because it was cut off.
    - A run that did its work but left out its result line is described as "usually a self-abort before doing work".
    - When a recipe calls another one that stopped for a person's decision, a retry starts the called recipe again from its first step.
    - Agents are still told to park a record as waiting for approval when a check can't be done. Since 3.12.0 that case should be "blocked".
    - The panel can show an old state after a change. For up to 30 seconds that is a feature's details after you save it, and a recipe after "Reload recipes"; an editor opened in that time can start from the old text. The project list can stay old after a change to milestones, reports or interview answers until it refreshes.
    - When a recipe can't be loaded, its page shows an empty editor instead of an error.
    - The Runs page can write its filter into the address of the page you just opened, and replace that page's own.
    - An idle timeout for a single CLI that equals the shared value is stored as fixed. When the shared value changes later, that CLI doesn't follow, and Settings doesn't say so.
    - For a project without a frontend port in its config files, a run doesn't start the project's app. Its live checks then stay open and wait for a person.
    - The Milestones view and the project list count finished features by different rules, so the same project can show two numbers. The hidden Spernakit template is counted in some places and not in others.
    - The last lines of a run's live output can be missing in the panel when the run ends. The saved transcript has them.
    - The panel's access log records a missing frontend asset as a success (200).
    - Codex sometimes prints two events on one line. aidd then drops both, so a run's record can lack a command's result, an error or the token counts. The transcript still shows them.
    - When aidd hides an `Authorization: Bearer` token in a line of JSON without spaces, the text after the token can be missing from the log. This happens more often than in 3.13.0, because a header and its token are now held back until they can be read together. The token itself stays hidden.
    - While a run waits because z.ai's weekly limit is used up, the panel shows it as running. Only its log says that it waits; after an hour the run ends.
    - A run that leaves an unreadable `roadmap.json` still counts as completed. Only a note in its summary says so.
    - A run's summary can list a failed command as blocking although a later one in the same run fixed it.
    - The Director can rank a critical audit finding below routine interface work, and leave it out of its suggestions.
    - When the panel starts after a pause, it tries two overdue scheduled tasks for the same project at once. If the first has made the project busy, the later one is skipped and never runs. The task's history shows it as skipped.
    - A project disappears from the project list, without a message, when its `.aidd/.artifacts-check.json` exists but can't be read.
    - The project list and a project's own page can show a different artifact health, because the list uses the last saved check.
    - In a project that tracks `.aidd` in Git, a file the panel writes under `.aidd/runtime/` can make the project's own format check fail. Adding that folder to `.prettierignore` helps.
    - A project card can leave out the ports of a project that has fixed ones. It then looks the same as for a project without any.
    - A folder with an empty or leftover `.aidd` folder in it is listed as a project. Opening it there writes a small check file into that folder.
- About 50 smaller points are open too, in layout, wording, speed and code structure. The highest rating among them is medium; most have no rating, and each was read before it was counted here.

## [3.13.0] - 2026-12-26

### Changed

- aidd's messages and its reference documents now use American spelling throughout. Only the wording changed, such as "canceled" for "cancelled" and "not recognized" for "not recognised".
- The guides now cover what was only in this changelog or in `--help`: dismissing an audit finding, merging milestones, starting a project's app for a run and stopping what a run left behind, what Kill does when it can't confirm that a run ended, and three environment variables. `deployment.md` no longer says that a restart never rebuilds the frontend, and `aidd findings dismiss --help` now also names `blocked` findings.
- Updated packages: Vite 8.4.6, `@vitejs/plugin-react` 6.4.0, lucide-react 1.96.0, zustand 5.1.1 and hono 4.13.26, and for development globals, Knip and typescript-eslint. The project aidd starts for a new app takes the four of them it uses as well. `bun run audit:dependencies` no longer ignores any advisory: the four it skipped are fixed in the lockfile.
- The leak guard that aidd installs in a newly guarded project finds more and is faster (smokestack 1.6.1). It now also reads the plain text inside binary files, such as a key in a picture's description; before, that could pass while the guard said it had checked the file. It reads many new binary files together, so a commit of 1,344 audio clips takes about a minute instead of 21. When it can't use one of your private patterns, it now always says so; on Linux it sometimes gave another reason, though it refused the commit either way. In a binary file it still can't see a secret that is shorter than six characters, uses other characters than plain ASCII or sits in compressed data. A project aidd already guards isn't changed by upgrading aidd.

### Fixed

- A merge that one of the project's git hooks refuses is no longer reported as a conflict. When a run's work had to be merged with newer commits and, say, a leak guard refused that merge, aidd started its conflict resolver and advised resolving a conflict that wasn't there. The run now says that a hook refused the merge and what the hook reported, with secrets removed. The project is left untouched, the run's branch is kept and the exit code is still 77 (record remediation-20261222-merge-back-hook-refusal-is-reported).
- A run is credited only with the commits it made. Until now, every commit that landed on the branch while a run was going counted as its own, so a teammate's commit could appear in the run's summary, and could even stand in for a commit the run never made and complete its feature. aidd now looks for Git's own line in the output of the run's commit commands. Failing that, it accepts the same line read back later, for example from the file the output went to, or a commit made while a commit command of the run's was going; such a commit is marked `inferred` in `.aidd/runs.jsonl`. The other commits are listed apart as `concurrentCommits`, and the run's summary names them. In an iteration that reports no tool call at all, every commit still counts, marked `unknown`. One limit: a commit made by a script that hides its output and that aidd doesn't recognize as a commit command is listed as concurrent, and the feature it finishes is then parked as `blocked`. A run in its own worktree isn't affected: nobody else commits on its branch, so every commit there counts (record run-credits-only-its-own-commits).
- An artifact refresh is no longer told to commit. aidd's prompt told every run to commit, this one too, although the `refresh-project-artifacts` skill leaves its edits for the project's lead. The prompt no longer asks for it here and says that documentation and changelog edits stay in the working tree. The run's summary and its finish notice name the documents it left, and they don't make the run count as unclean; any other source file left behind still does. If such a run commits anyway, both carry a `no_commit_contract` line with each commit. aidd only reports it; the lead decides what happens to the commit (record refresh-runs-make-no-commits).
- `aidd land` now deletes a held run's restore points (`refs/aidd-checkpoints/<run>/`) when it removes the run's worktree or finds it already gone. They used to stay in the repository for good. A worktree that land keeps keeps them too (record remediation-20261218-held-run-checkpoint-refs-are-never-pruned).
- A coding run in its own worktree that crashes keeps its `.aidd` edits. When aidd itself hit an error during such a run, it removed the worktree and deleted the run's record, changelog and doc edits with it. They are now copied to `.aidd/reports/evidence/runs/<run>/metadata/` first, as for a run that ends blocked, and the worktree stays if that copy fails. A process that is killed outright isn't covered (record remediation-20261219-a-run-rolled-back-after-a-throw-keeps-its-metadata-edits).
- The page crawl (`bun run crawltest`) judges five things correctly that it got wrong:
    - A page that only quotes an error, such as a run's transcript with "Something went wrong" in it, no longer fails the crawl. The crawl now looks for a marker that aidd's own error page carries, not for words.
    - A failed check of the not-found page is now in the report as well. Only the exit code used to say so, while `logs/crawltest.json` and its summary reported success.
    - The buttons of the sidebar and header no longer use up the clicks meant for the page itself. They are tried once per crawl, with a limit of their own, a control that has gone doesn't count, and the report lists how many of a page's controls were left untried. The crawl also no longer clicks whatever took a vanished button's place. Because it now reaches more of a page's own buttons, it also leaves alone those that act on one click, such as "Restart", "Commit" and "Shutdown", by their text or their label.
    - A page without speed measurements no longer passes unnoticed. The analysis now fails for every visited page that lacks one of the five Web Vitals, and names both. A measurement counts for the page the crawl opened, also after a redirect or a click changed the address. The crawl also waits until the page has been idle before it moves on; on pages busy drawing, the reaction time (INP) used to get lost.
    - The profile matrix is no longer taken for a project's page. The crawl looked for a Features tab there and failed.
- An audit that does not apply to a project is no longer counted as out of date. The FEASIBILITY audit examines a proposal awaiting a decision, so on a project without one its agent rightly answered that it doesn't apply. aidd recorded that as "could not run", showed the audit as missing, and picked it again in every later `--audit-all` run. The run now says "not applicable" with the reason, the panel shows the same and leaves the audit out of the coverage, and FEASIBILITY runs again when a launch names it. The AI audit can answer this way too, and is asked again once the project's code has changed enough or the answer is 30 days old. No other audit can: aidd refuses the answer from an audit whose definition doesn't declare a condition.
- A file that was already uncommitted when a run started, and that was changed during the run, could also be reported as "rewritten with the same content". That happened when the file was written at the moment aidd was checking it, and was seen on Linux. Every change was reported before, too; only the extra line was wrong.

### Known issues

These are accepted for this release, which covers everything since 3.10.7:

- Still open from 3.6.0: the native agent's tools can run executable code that reaches outside the bash workspace boundary. Closing it needs a boundary that the operating system enforces, and that work is put off to a later version.
- None of the 37 audits that apply to aidd was rerun for this release, so aidd has no current audit report on itself.
- Grok, Cline, KiloCode, OpenCode, Ollama and OpenAI had no real run since 3.10.7. Only aidd's automatic tests cover them. Claude Code, Codex, the native backend and LM Studio were used for real in that time.
- On Linux and macOS, stopping a script can still let its next command run. In `sleep 60; rm -rf build`, stopped during the sleep, `rm` can start and run to its end; aidd doesn't stop it, and can still report the stop as complete. 3.10.7 had the same gap, but 3.13.0 makes it longer. A fix is planned for 3.14.
- The native agent's file tools can write into the project's own `.git` folder. An agent could place a Git hook there that runs at the next commit, outside aidd's checks for commands. 3.10.7 had this too. A fix is planned for 3.14.
- When Z.ai withholds an answer, breaks it off or runs out of room, aidd can take it as finished, because it doesn't know three of Z.ai's reasons for ending. 3.10.7 had this too. A fix is planned for 3.14.
- aidd removes known kinds of keys from its logs and records, but in running text it doesn't recognize five kinds yet: tokens from Slack, GitLab, npm and Google sign-in, and bare JWTs. Look through a log before you share it. 3.10.7 had this too. A fix is planned for 3.14.

## [3.12.0] - 2026-12-24

### Added

- A provider key can come from a file, so the panel has it however it is started. `providers.<name>.apiKeyFile` in the user config names a file holding the key, used when the environment has none. Before this, only a start that set the provider's variable had a key: a panel started with a plain `bun run start:web` looked healthy, and then every Director cycle and native run failed at once. Direct AI reads the file for every request and a native run reads it as it starts. The key goes only to the provider's default endpoint, or to `apiKeyFileBaseUrl` when that is set, so changing a base URL in Settings can't send it anywhere else. Both settings are accepted only from the config file; the settings API refuses them. A provider the panel would call without a key now gets one line at startup, naming both ways to supply it, and an error that quotes the key back has it removed. A reply that isn't valid JSON is now reported without quoting it. A blank `NATIVE_API_KEY` or provider variable now counts as unset for native runs too, as it already did for Direct AI (record remediation-20261221-panel-started-outside-its-launcher-has-no-provider-key).
- Two feature statuses, `blocked` and `awaiting_acceptance`. A record a run parks is now `blocked` instead of `waiting_approval`, with a kind and a `waitsOn` sentence naming who or what clears it. The five kinds are a failed gate, a blocked verification, a held-for-review branch, a flailing stop and a timed-out verification. `waiting_approval` keeps its own meaning: planned work past the MVP milestone, and an agent's own STOP-AND-PARK question. `awaiting_acceptance` is for finished, reviewed work on main that waits only on a named person's acceptance. Its `acceptanceContext` names the acceptor, what is owed, the commits and the gate. `aidd records close --accepted-by <who> --evidence <text>` completes it and writes the acceptance beside the context. No run selects either status. Every store write and records change refuses a `blocked` record without its `waitsOn`, and a completion that skips the acceptance it owes. The Dashboard queue now lists all three parked statuses, each with what it waits on. A blocked record can be returned to backlog from the panel, which removes its park; a record awaiting acceptance can't be moved from the panel at all, and approval stays for `waiting_approval` only. Records parked before this change stay `waiting_approval` and valid. A project moves its own with `aidd records change`, which sets the new status with its `blockingContext` or `acceptanceContext` and validates the record before writing it (records blocked-status-for-condition-parked-records and awaiting-acceptance-status).

### Changed

- Every panel route that starts work now asks who is starting it. A run, directive, continuation, recipe, skill, audit, **Run now**, Director cycle, chat message, suggestion launch, project create, import, implementation start, retried init or maturity step must carry `launcher` in its request body: a name of 1 to 64 characters with no control characters or line breaks. A request without one is refused with a 400 that names the field, before anything is started or written. The panel sends `panel`, the Telegram bridge `telegram`, and the MCP server `mcp` unless its caller passes its own `launcher`. Each run and recipe session records the name, and a run's details show it as the caller's claim, or as aidd's own record for work aidd started: `schedule:<task>`, `chain:<run>`, `director-cycle:<cycle>` or `pipeline-session:<session>`. A script or agent that calls these routes directly needs to add the field (record remediation-20261219-run-launches-record-no-launcher).
- aidd no longer moves a launch to another backend on its own while its backend rests. A launch from a default, a schedule, a recipe step or the Director is now refused with the rest's reason and end (409 in the panel, exit 2 on the CLI, a failed scheduled execution) unless you allow a substitute for that backend in your user config. `providerRestSubstitutes` is now a map keyed by the resting backend, such as `{ "native": ["codex"] }`, read only from the user config (a project's own config cannot allow one), and there is no built-in list; the old flat array is refused, so a config that set it needs rewriting in the new form. When every allowed substitute rests too, the refusal still names the requested backend's own rest and adds when the first of those rests ends. `aidd rest` and Settings → Provider Rest show what each backend may use, or that none is allowed.

### Removed

- `bun run news:digest` and the daily news digest behind it. They now live in their own repository, outside aidd. The lockfile sweep the digest's security section relies on, `bun run advisory:sweep`, stays here.

### Fixed

- aidd's process clean-up no longer stops programs that aren't its own. After a run, a pipeline step or a test phase, aidd looks for processes left running and stops them, and it found them by following parent process numbers. Windows keeps a dead parent's number on its children and soon gives that number to a new process, and a process listed without a start time counted as ours. So when a short-lived test process got the number of the program that had once launched another application, everything under that application was stopped as a leftover. On 2026-12-23 this very probably closed Summon, while the test runner was stopping 115 leftover processes. aidd now stops a process only on proof that it belongs to the run: its parent is already known to belong and still holds its number, and it started no earlier than that parent. Anything that can't be proven, a missing start time included, is left running. On Windows each stop goes through a handle to the exact process that was checked, so it can't reach a later one with the same number. On Linux and macOS aidd checks the start time again just before the signal, but a process that ends between the two can still leave its number to another. Each stop is logged with its name, number and parent. The same rule now covers a cancelled or timed-out command, an app stopped from the Dashboard, a killed run and `stop:web --force`, which no longer uses `taskkill /T`. An app or a backend whose recorded number has since gone to another program is left alone, and a Spernakit app is stopped only through its own stop script: its pid files hold just a number, so aidd names what is still running under one instead of stopping it. If aidd can't confirm that an app stopped, the Dashboard says so and keeps showing it as running, and `stop:web --force` exits with an error, where both used to report success. A stop is reported as complete only when a last look at the process list shows nothing new and nothing it couldn't judge. No test's own process can stop a real process unless its file says it starts its own, and never one older than the test run (record remediation-20261223-process-cleanup-can-stop-unrelated-programs).
- Stop and Kill no longer show a run as ended while it keeps working. aidd took a run it is not allowed to signal, such as one started as administrator, for one that had already exited: it marked the run stopped or killed, deleted its stop request, and the run went on editing the repository. Stop now leaves the request in place, and the run ends after its current iteration. Kill checks that the process has really gone; if it has not, the run stays listed as running, is asked to stop, and Kill says so. The exception is a run that has stopped reporting in and whose process can't be confirmed as its own, because there is no start time to compare: Kill marks that one ended and leaves the stop request for it. A command-line run that has stopped reporting in but whose process is confirmed still running stays listed as running, where the list used to show it as failed. A recipe session stopped before the panel has picked it up again after a restart now stays stopping until its run ends, instead of being marked stopped at once. Kill also no longer signals a process that merely took over the run's old process number. (`process-probe-reads-eperm-as-alive`)
- A run's summary no longer keeps a credential the agent quoted in it when the run ends early. aidd already removed secrets from the summary it writes to `.aidd/runs.jsonl` at a normal end, but not from the line it writes for a stopped or crashed run, nor from the live run record in `.aidd/active-runs`, which the panel stores its copy from. All three now have the same secrets removed, and the recorded command arguments are still written as given, so a replay runs the same command (record remediation-20261222-early-ended-run-summary-skips-secret-scrub).
- `bun run start:web` no longer starts the panel on a frontend older than its source. It used to start whatever `frontend/dist` held, so a restart after a source change served the old pages, and after a contract change a page could break (the Run engine crash of 2026-12-22). `start:web` now rebuilds the frontend first when any input of the build is newer than the built `index.html`: frontend source, `frontend/public`, `shared/src`, the build configuration or the lockfile. The build runs beside the live one, into `frontend/dist.next`, while the running panel keeps serving, and the old panel stops only once the new build has been checked, for a restart from the panel's Settings page as for one from the command line. A restart from the panel stops only the panel that asked for it, so another panel that took the port during the build is left running. After a listener change on the same address, the Settings page waits for a new panel, told apart from the old one by the `instanceId` that `/api/v1/health` now reports, before it reloads. After a change of address it waits for the old panel to stop answering and the new address to answer, then offers a link, since it cannot tell the new panel from another program on that port. It says so instead of moving if the restart was refused or the new address never answers. An input edited while the build runs triggers one more build, and `start:web` refuses if the inputs keep changing. A dist that was current is checked again after the old panel stops. A failed build leaves the running panel and its pages as they were, and `start:web` exits 1. One limit remains: an old panel that has begun to stop but takes longer than `start:web`'s wait to exit ends with the start refused and no panel running, as before. Each start that builds or refuses adds a dated line to `logs/start-web.log`, with the build's output in `logs/frontend-build.log`. A start with nothing to build stays quiet. Only one `start:web` runs at a time per checkout, so a second start exits 1 instead of building into the same folder. A backend started another way still warns when the frontend is stale, now over the same inputs (record remediation-20261222-panel-starts-on-a-frontend-older-than-its-source).
- On the Dashboard, a record waiting for approval can be set aside from its row again. The row's Dismiss button asked to send the record back to backlog, which the panel never allows from `waiting_approval`, so every click showed a failure and the record stayed where it was. The button is now **Defer**, like the one on the project's Features tab: it keeps the record and stops asking for approval. Both buttons and the panel's check read one shared status, so they can't disagree again (record remediation-20261219-dashboard-dismiss-refused-for-waiting-approval).
- The Dashboard and the projects list now show a feature change made from the panel straight away. Approving, deferring, returning to backlog, deleting, dismissing or editing a record wrote it to disk, but the project listing stayed cached, so the refresh that followed the click got the old listing and the row stayed where it was until something else refreshed the page. Clicking the row again then failed, for example "Deferring the feature failed". Each of these changes now clears that project's cached listing once it succeeds, and a change the panel refuses leaves it alone (record remediation-20261222-panel-feature-writes-leave-the-dashboard-stale).
- A directive run on the native backend whose agent finishes its work but ends with a prose summary instead of the `AIDD_RESULT` marker can now be asked for the marker before its turn ends. A directive needs that marker, so such a run used to record a missing result and fail with exit 73 even though the work was done; three runs ended that way. The loop asks at most once, and only while its budget for follow-up requests remains, and it asks for the result as the work stands, so unfinished work still reports itself unfinished. If no marker arrives, the existing outcome rules apply as before. Coding and audit work isn't asked, since coding's contract forbids the marker for blocked or unverified work, and the external CLI backends are unchanged, since they can't be asked mid-turn (record native-loop-nudges-a-missing-result-marker).
- A run that committed its work and then ended without success no longer loses those commits. Teardown kept a run's uncommitted source but deleted its branch whenever the checkout was clean, so a run whose agent committed everything and was then stopped, for example by the provider's turn limit, left its commits reachable from nothing. aidd now keeps a discarded run's commits on `refs/aidd/kept/<run id>` unless the branch the project checkout had when the run started already holds them. Another branch holding them doesn't count, including one the checkout was switched to during the run. The run's `runs.jsonl` line always names the ref, and an open record the run worked on may also carry a pointer to it. `git branch <name> refs/aidd/kept/<run id>^1` takes the commits up. If aidd can't write the ref, or it doesn't read back as the run's commits, the branch and worktree stay. The blocked run's summary now also names what stopped it first, as "backend stopped: max turns reached: 500", and lists as blocking gates only those whose last run failed, so a gate that went red and then green is no longer named (record remediation-20261219-blocked-run-loses-its-commits).
- When aidd newly guards a project with its commit hook, the project can commit. The hook loads two leak-guard modules from beside itself, `leak-guard-scan.sh` and `leak-guard-private.sh`, and aidd didn't install them, so every commit stopped with "leak-guard-scan.sh is missing, so nothing was checked." aidd now installs every file the hook loads, and `check:hook-parity` follows what the pinned hooks load and fails when aidd's list doesn't match. A project already guarded with the incomplete set isn't changed by upgrading aidd, which leaves a smokestack-managed hooks folder alone; smokestack's fleet delivery repairs it (record remediation-20261218-history-guard-installs-a-broken-commit-hook).
- When aidd newly guards a project with its commit hook, a commit whose pre-commit hook was killed before the leak guard finished is refused. Git for Windows treats a killed hook as a pass, so smokestack's pre-commit writes the leak guard's verdict and its `commit-msg` hook refuses a commit without one, but aidd installed only the pre-commit, so the verdict was written and never read. aidd now installs `commit-msg` with it, and `check:hook-parity` fails when the hooks aidd installs leave out one that shares that verdict. A project's own `commit-msg` is never replaced, and neither is any hook aidd finds already there but can't read, including a link whose target is gone, which it used to treat as missing; the install is then reported as incomplete. Nothing is added beside an older pre-commit that writes no verdict, because `commit-msg` would then refuse every commit. A project aidd already guards isn't changed by upgrading aidd, which leaves a smokestack-managed hooks folder alone: a smokestack carrier gets `commit-msg` from smokestack's fleet delivery, and one that isn't a carrier stays without it (record remediation-20261219-history-guard-installs-commit-msg).
- When aidd newly guards a project, a merge that git finishes by itself is now checked for secrets, and refused if it brings one in. Git runs no pre-commit hook for such a merge, so until now nothing read what it added. aidd takes smokestack 1.3.14 and installs its `pre-merge-commit` hook beside `commit-msg`, which now refuses a merge the leak guard hasn't finished reading. A project's own `pre-merge-commit` is never replaced; `commit-msg` is then left out too, because it would refuse every clean merge. A project aidd already guards isn't changed by upgrading aidd: a smokestack carrier gets the hook from smokestack's fleet delivery (smokestack record leak-guard-runs-on-clean-merge-commits).
- When aidd guards a project, it no longer writes a guard script through whatever is at the guard's name. A link there, whether its target exists or not, a guard file with a second hard link, or a hooks folder that is itself a link or junction or sits under one inside the repository, had the copy written outside the project's hooks folder, possibly outside the repository. Each now leaves the install reported as incomplete with nothing written for that hook, and so does a directory or anything else aidd can't inspect at a guard's name. A guard already present beside a hook aidd keeps is still left as it is, and a leftover ordinary guard file on a fresh install is still replaced. These are checks made before writing: each file is then put in place by a hard link, which fails on any entry made at its name since, or by a rename that replaces the entry, so neither writes through one. A hooks folder swapped for a link between the check and the write is not caught. On a volume without hard links, such as FAT, exFAT or some network shares, aidd now installs no hooks and reports the install as incomplete, where before it installed them (record remediation-20261220-history-guard-guard-copies-follow-links).
- An audit that can't run a check it requires, for example because the app address it must test doesn't respond, now ends as could-not-run with the reason, instead of ending with no result and being retried. The audit prompt used to tell a blocked agent to describe the blocker and leave out its result, so aidd recorded an audit that produced nothing and paid for a retry that couldn't succeed. The prompt now asks for the could-not-run result, naming the check and why, even after other checks have run. aidd records that reason, doesn't retry the audit in the same run, goes on to the next audit and leaves this one stale. The instructions to return findings, a report and a zero-findings justification now apply only to an audit that completed (record remediation-20261127-blocked-audit-ends-with-no-result-and-retries).
- A managed run on another project now finds that project's app up when it needs to check the UI. Before, the run was given the app's address and told the app "was launched outside your session", so whenever the app was down, every record needing a live UI check was parked. When the address doesn't answer, aidd now starts the app through its launcher for the run, or for a whole pipeline session across its steps. Once the last run or session using it ends, aidd stops the instance it started. An app that was already running, or one you stop or restart yourself in the meantime, is left alone. If aidd can't bring the app up, the run is told why, for example "aidd could not start it: …". A run killed while its app is starting is never launched. Runs on aidd itself are unchanged. There are three known limits. When a run's app has to be started, aidd waits up to 60 seconds for it to answer after the launcher finishes starting it, and other queued runs and a crash restart can wait behind that startup and readiness check. aidd keeps track of the apps it started only in memory, so after a panel restart an app aidd started stays running and aidd won't stop it. If the app is changed outside aidd between a crash and its restart, aidd may lose track of who owns the restarted app and leave it running (record remediation-20261113-unlaunched-target-app-parks-ui-verification).
- Two quick changes to the project Features tab's filters now both stick. Each filter change built the next address from the page's last drawn state, so a second change made before the page had redrawn erased the first. That happened most at phone width, where the redraw is slower, and it made the crawl's Features filter check fail now and then at the iphone-plus size. Each change now starts from the current address. The crawl's check also waits for the project to finish loading before it looks for the Features tab. Before, it often ran while the page still read "Loading project…", found no tab and passed without checking anything. A project that never shows the tab is now reported, and a failed wait says which step it was in (record features-tab-filter-check-fails-intermittently-at-phone-size).
- The scenario guard now notices when a run drops a whole scenario from a catalogue that titles its scenarios `Scenario 1.2: …`. It recognised only `## 3. Title` headings, so it read such a catalogue by the numbered steps inside each scenario, and a deleted scenario went unreported. A heading of the form `Scenario <id>: <title>`, at any level and with a whole or dotted number, now counts as a scenario. Of the 52 catalogues under D:/applications, only wopr-decryptor's are read differently (58 scenarios instead of 25 step numbers). `bun run check:scenario-catalogs` checks every catalogue's scenario headings against what the guard reads, for use before any change to how catalogues are read (record scenario-guard-keys-scenario-prefixed-headings).
- The scenario guard now also notices when a run drops or changes a whole journey in a catalogue that titles them `## J1-morning-review` or `## J21 — Title`. It read such a catalogue by the numbered steps, so a deleted journey went unreported. Each journey is now one scenario, named by its letter and number, and a table outside those sections still adds a scenario for each row that opens with a journey. Of the 53 catalogues under D:/applications, only deeper's is read differently. `bun run check:scenario-catalogs` now accepts those table rows, and still reports a heading the guard doesn't read (record remediation-20261219-scenario-guard-keys-journey-headings).
- In the web panel, a filter or tab change no longer erases the one made just before it. Setting two filters quickly on the Projects list, or a filter and then a tab on a project page, could keep only the last, because each change started from the page's address as it was at the last redraw. Every filter bar, sort and tab switch on the Projects, project, Skills, Recipes, Audits and Settings pages now starts from the address as it is at that moment. The Projects list also keeps other parts of its address when it restores your saved filters, and the automatic clean-up on the Projects and project pages no longer changes the address once you have left (record remediation-20261219-url-writers-start-from-the-last-render).
- `bun run smoke:qc:fast`, and so the pre-commit hook, now runs the licence check, so a commit that adds, removes or renames a distributed file without updating `licenses/distributed-materials.json` is refused and the file is named. Until now only the full `smoke:qc` ran it, and a hook a smokestack delivery added reached main unclassified. The check's cache now covers every file git lists, dot files included. It missed 26 distributed files, among them aidd's own Git hooks, so the full gate could replay an old pass after one was added or removed.

### Security

- An external coding CLI now starts with only the provider key it reads itself: Codex gets `OPENAI_API_KEY`, Grok gets `XAI_API_KEY`, and Claude Code, Cline, OpenCode and KiloCode get neither. Before, every external CLI received both, so an agent in one of them could print a key meant for another. `NATIVE_API_KEY` and `ZHIPU_API_KEY` still reach no external CLI. The rule covers the whole environment the CLI starts with, including variables aidd sets for that command, with names compared regardless of case. OpenCode or KiloCode set up for an OpenAI provider through `OPENAI_API_KEY` in the environment no longer receive it, so keep that key in the CLI's own configuration instead (record remediation-20261217-external-clis-get-other-providers-keys).

## [3.11.37] - 2026-12-19

### Fixed

- An expanded maturity stage that still has missing, stale or failed required items no longer says "Nothing to run". It names the earlier stage holding the project's next step, as in "The next step is in 3. Mapped.", or shows nothing, so an Audited stage with 22 missing audits no longer reads as finished. "Nothing to run" now appears only when every required item is fresh or not applicable, and a stage with a deferred item gets no line. The **Re-run intake** button shows an arrow instead of a play icon, since it opens the Management card and launches nothing (record maturity-stage-hint-matches-its-items).

## [3.11.36] - 2026-12-19

### Added

- A recipe or Director suggestion can now be launched to hold its work for review. Tick **Hold for review** on the launch form, or set `"hold": true` on an `aidd-cli` step to make a recipe always hold. Every step then works on one branch in a locked worktree, the checked-out branch doesn't change, and one `aidd land` takes all the steps. A recipe with a shell, audit, interview or triumvirate step or a hook is refused at launch, and the message names the step. So is one with a skill that runs as an audit, publishes the work or changes other projects, as `ship-changes` and the Spernakit dance recipes do. The checkbox shows this before you launch, and it stays ticked for a recipe that always holds. Each step is checked again as it starts, in case the recipe was edited. Once something is held, a failed step ends the session, whatever its retries and `onFailure` say, and leaves the earlier commits in place. A run that finished but left work aidd could not hold counts as a failed step. `"whenHeld": "skip"` leaves a step out of such a session, as both remediation recipes now do with Consolidate features. The session's `metrics.json` names the held branch, head and worktree, and its report shows the branch and the full `aidd land` command until the work lands.
- Several runs can now build on one held branch. `--hold-session ID` keeps a held run open to the later steps of one pipeline session, and `--hold-run ID` makes a later run join that hold: it works in the same locked worktree, on top of the earlier commits, and sees the records they completed as completed. The pin moves only when a step succeeds and its work is committed, so a failed step never loses or replaces what was held before it. `--hold` now also takes validate and directive runs. `aidd land` refuses a hold whose session is still open or whose worktree a run is using, and `aidd land --close-session ID --reason TEXT` closes one whose session won't come back.
- The `document-changes` skill takes `--since <commit>`, which documents only the work after that commit. Its entries always go under Unreleased and it stamps no version. If the commit is missing from the checkout, or isn't an ancestor of `HEAD`, the skill stops and changes nothing (record document-changes-covers-a-commit-range).
- A recipe step can now run only in a session that holds its work: `"whenHeld": "only"` leaves it out of every other session, and of a held one that has held nothing yet, with the reason in its report. Such a step can use `{heldBase}`, the commit the held branch left main at, so it covers only the branch's own work. As the step starts, aidd checks that commit in the held worktree and fails the step rather than reading a wider range. The recipe's page shows **Only when held** or **Not when held** beside such steps.
- `remediate-bugs` and `remediate-audit-findings` now end with **Document changes** in a session that holds its work and has held something. It runs `document-changes --since {heldBase}`, so it documents only the held branch's own commits, under Unreleased, with no version. Every other session skips it, as before. If it fails, the remediation commits stay held and can be landed.
- A finished run's details now show where its held work waits: the branch, its head and the worktree. A run outside a session also shows the command that lands it, and a session's step says when it added nothing to the branch.
- The `instruction-history-sweep` skill reads the instruction files agents load: AGENTS.md and CLAUDE.md files, and a Summon team's rules, policy, notes, registrations and session prompts. It reports each passage that tells history instead of stating what holds now, such as "it used to work this way" or "X once did this, now Y does". Each finding gives the file and line, the passage, a present-tense rewording and the file's owner. Decision citations stay. The skill reads only what the caller may read, lists the rest as not read, masks secrets in what it quotes, and edits nothing. It writes its report only to a new, ignored file, refusing an existing file or a link (record instruction-history-sweep).
- The panel now records how far back its launch history is complete. Pruning or purging launch history, a launch that failed to record, and a panel that stopped without a clean shutdown each move that point forward. `GET /api/v1/telemetry/resources` returns it as `coveredSince`, with the `windowStart` it applied, so a zero in a fully covered window can be told apart from missing history. Until the first boot of this version, or after a boot that could not check it, the value is `null` and counts read as unknown. That first boot sets the point, so a window reads unknown until it starts after that point: 90 days after upgrading for the default. A crash, a shutdown that could not stop cleanly, or a purge moves the point again, with the same wait. When the database cannot record that a launch was lost, and for every launch recorded after a clean shutdown began, the panel writes the gap to `data/telemetry-gaps.journal`, which the next start applies, so these move the point as well.

### Changed

- A project's maturity figure is now labelled **Evidence coverage** and shows what it counts: how many applicable required items have evidence, out of how many apply. Beside it are the fresh, stale, deferred and missing counts, with not-applicable items named apart, for all evidence and for audits alone, and the project's passing and open features, which the figure leaves out. Each stage reads its count the same way, naming its deferred and not-applicable items, and a stage with nothing applicable says "none applicable" instead of 0/0. The Audited stage splits its audits into the same counts. The counts stay on a phone when every stage is complete, and a complete project reads **Fully matured** only when some evidence applies and all of it is fresh; otherwise it reads **Checklist complete**. The maturity ring draws the same figure as its centre, covered of applicable, instead of the seven stages, on the project page, the Projects page and the dashboard. The ring, the coverage figure and a stage marked complete are green only when everything applicable there is fresh; a stage settled by deferrals or stale evidence still says complete, in a plain tone. The projects list and the dashboard now score maturity from the artifacts on disk, as the project page does, so a project shows one coverage figure everywhere; before, they read the last saved artifact check, which was missing or old until the project page was opened. The artifact health beside it on the projects list still comes from that saved check, so it can read unknown or older than the project page until the page is opened; making it match is planned for 3.12. Waiving or restoring an item updates the dashboard straight away.
- **Mark N/A** is now **Waive…**, and it asks for a reason. **Not applicable** takes the item out of the count. **Deferred** records a decision to leave it for later: it stays in the count, uncovered, but its stage no longer waits on it and it is no longer offered as the next step. Each waived row shows its reason or decision, on the maturity overview and the Artifacts tab alike (which lists them even before an artifact check has run), and **Restore** clears either. The reason sits on its own line under the row, so it no longer wraps in a narrow column on a phone. Items marked N/A before this change stay not applicable, with no reason recorded, and Restore clears them too, including audits recorded under their bare name.
- The dashboard's Fleet Maturity card no longer shows an average across the fleet, since each project's coverage counts against its own profile. Its header counts projects with gaps, complete and unavailable, rows list projects with a gap first and then by name, and each row shows covered of applicable instead of a percentage. A complete project's next step reads "nothing".
- The last maturity stage is now **Release evidence**, not Shipped, because it only checks that a deployment runbook, deploy configuration where the profile needs it, and a local git tag exist, and a tag doesn't show that a revision was distributed or deployed. Its tag row is now **Local tag**, and the projects filter reads "In release evidence". On the project page the stage also says what the local tags point at, without changing what completes it. It names the highest `vX.Y.Z` tag and the newest `deploy-YYYYMMDD-HHMMSS` marker the deploy recipe writes, taking the first of each that names a commit. Each shows its commit and date, and whether it is at HEAD, a number of commits before or after it, on a different line of history, or unknown in a shallow history. A local project with no deploy marker reads "No deployment expected". When git can't be read, the page says so instead of saying there are no tags. Only local tags are read, not GitHub, package registries or running servers, and the projects list still checks tag presence without running git (record maturity-release-evidence-stage).
- **Schedule** on a recipe's launch form is now off while **Hold for review** is ticked by choice, with the reason beside it, since a scheduled session holds only when the recipe requires it. Before, scheduling dropped the tick without a word.
- The **Held for review** badge's tooltip no longer says main is unchanged, which stopped being true once the work landed. It now says the run kept its commits on a branch for review instead of merging them.
- Each audit row in a project's maturity overview now reports that audit's own most recent completed run: when it finished and how many findings it recorded, beside the date of the audit's newest report. Only a run that recorded findings for the audit counts, so a project-wide run that stopped before reaching an audit is no longer shown on its row. A row with a report but no recorded completion, including a report from an attempt that could not run, says "no recorded completion", and "never run" appears only when there is neither. Stale items to refresh are now listed under the overview even when every stage is complete, each naming its stage when it isn't the current one. The step for a project with no feature records is now **Re-run intake**, which opens the Re-run intake card on the project's Management tab instead of launching anything (record maturity-audit-rows-from-own-run).
- The `catalog-usage` skill reads the panel's launch telemetry again. Each item's launches in the window (90 days by default, `--days <n>` to change it) and its last launch come from the panel, and an item nothing references with a known zero of launches is marked a candidate for retirement. The counts are known only when the panel's recorded history is complete from before the window starts, so until then they read `unknown` and nothing is a candidate. A panel that isn't running, doesn't answer within 10 seconds, or answers without a readable list of resources leaves every count `unknown`.

### Fixed

- A pipeline session no longer stops at a step whose run parks its work. A run held for review, or parked on a merge conflict, ends once its CLI exits, but the session went on waiting for up to six hours, so a held session never reached its later steps, and Stop and Force stop could not end it. Its step now ends there: in a held session the next step joins the hold, and elsewhere the step fails as needing a person, with no retry or auto-fix, and the session follows its `onFailure` setting. A held run inside a session no longer offers an `aidd land` command in its result, in the reason its record shows, in the reason a `"whenHeld": "skip"` step was left out, or when its hold's publication stopped partway (it says to land the run once the session has ended), since later steps may still add to the hold, and the panel's refusal to edit a held record now covers both kinds of hold; once the session ends, its report gives the command when the held pin can be read, and a person runs it. A run held on its own still offers it.
- A worktree run that ends with uncommitted source no longer loses it when its worktree is removed. Before removing anything, aidd keeps what was staged and what was on disk, without `.aidd`, on `refs/aidd/kept/<run id>`, which outlives the run branch and its checkpoints. The run's end message and its `runs.jsonl` line name the ref and its files, with `git show --stat` to inspect it and the steps that bring it back in a scratch checkout of the run's parent. Each record the run worked on and did not complete gets a pointer to it in `blockingContext.kept` where it can carry one, written under the same short claim panel edits take and without its status changing. A record waiting for approval with no blocking context, a held park, or one whose claim stays busy gets none, and the run's `runs.jsonl` line names it under `keptPointerUnwritten` instead. A run rolled back before it finishes writes neither; in every case the ref is still found from its own trailers. The next coding run on that record is told about the work in its prompt. A clean worktree is removed as before. Removal is also safer: the worktree goes only while it is still the checkout that was kept, a removal git refuses keeps the checkout, and one that stops part way, overruns or fails is reported as partial with the kept ref still named, instead of deleting the folder outright, and the run branch is deleted only at the commit that was checked. A worktree holding a nested git checkout is left in place with no kept ref, since a ref cannot restore one; the run's end message says so (record remediation-20261213-run-teardown-keeps-uncommitted-work).
- A run held for review can no longer leave its records and its pin naming different commits. Its record changes and the pin are now published from one journal in the git directory, and the pin is written last. If aidd dies partway, the worktree stays locked and `aidd land --apply` finishes the publication before it lands anything. `aidd land` without `--apply` only reports it. If someone has changed one of those records in the meantime, aidd stops before that file and names it, and `aidd land --settle --keep <path>=<sha256>` keeps that file as it is and finishes the rest. The pin file now decides what is held, ahead of the run ledger, and `--apply` reads it again under the checkout lease, so a pin that moved after the check is refused. The pin and the journal name the project folder they were written from, so another checkout of the same repository can't publish or land the hold.
- Panel edits to a project's records no longer overwrite each other or a held run being published. Feature, milestone, report, notes, profile, maturity-skip and interview-answer writes for one project now go one at a time, each reading what the one before it wrote. They also take a short claim that a held run holds while it publishes, a finishing worktree run holds while it writes its `.aidd` changes back, and `aidd records` holds while it applies. A panel write that can't get the claim within 15 seconds answers 409 and changes nothing. `aidd records` refuses, and a finishing run keeps its worktree for a person. Editing a file by hand isn't covered, and neither is a project without git, where no run works in a worktree.
- A hold that a crash interrupted is still known after it lands: a later `aidd land` says it has landed and finishes any cleanup left. Before, it said there was no such held run.
- The repository's credential-disclosure gate now tells a baselined run artifact that is missing from the checkout apart from one that was scanned and no longer discloses. A missing one is listed by path as not examined and no longer fails the gate, so an aidd run's worktree, which never has the ignored artifacts, can pass its baseline check. One that is present and clean still fails as stale, and a new disclosure still fails. Only a genuinely missing file counts as missing: an unreadable or malformed baseline, an entry outside the scanned folders, or a folder that can't be read fails the gate and names the path without echoing its contents. `--update-baseline` is still the only way to prune the list, and it now names each entry it drops.
- Deleting a milestone now puts a moved, completed feature in an earlier surviving milestone when that milestone's version range covers the feature's shipped version and comes before the delete's target, as merging milestones and Auto-place already do. That includes a feature shipped in the deleted milestone's own releases. When no such milestone covers it, the feature goes to the target. The preview says "placed by shipped version" for each such move. Before, every moved feature went to the target. Features the delete doesn't move are left where they are (record remediation-20261217-milestone-delete-reconciles-shipped-placement).
- A run on LM Studio, Ollama or OpenAI now keeps its transcript in its run log: each tool call and the model's text, as a Native run's log shows them, and the live console reads it back the same way. Before, the log held only its first line, however much the run did, because only a run on Native had its events written there. CLI backends still log their own output stream, once (record remediation-20261217-in-process-backends-keep-their-run-log).
- A run that releases its feature leases now removes the empty per-feature folders under `.git/aidd-feature-leases/`, the ones it emptied and any an earlier run left. Before, every feature a run ever leased left an empty folder behind for good. A folder that still holds a claim, or any other file, stays. A run that is taking a lease just as a neighbour removes its new empty folder makes the folder again and carries on (record remediation-20261215-lease-release-prunes-empty-folders).
- The milestone preview, which every create, edit, delete, reassign and merge stops at, now sits 20px inside its border like the milestone form, instead of touching it. Each warning in it starts with the feature it is about, so three features moved past MVP no longer show three identical lines, and a long feature id wraps instead of widening the dialog on a phone (record remediation-20261217-milestone-plan-dialog-inset).
- The pipeline-recipe and run-admission tests now wait for the state they check instead of sleeping for a fixed time or giving up after a few seconds. Their fake runs and steps stay up until the test releases them, so a slow machine can't end one before the test has looked. A wait that does run out, after 60 seconds, names what it was waiting for and what it last saw. No product code changed.
- A worktree run that ends without merging no longer deletes its `.aidd` edits. `.aidd` is never committed, so a run's record, changelog and doc changes lived only in its worktree and reached the project only through the write-back after a merge. A run that ended blocked, failed or stopped lost them when its worktree was removed. Before teardown, aidd now copies each `.aidd` file the run changed, and a list of those it deleted, to `.aidd/reports/evidence/runs/<run id>/metadata/`, which cleanup keeps, and leaves the project's own records untouched. Run state (iterations, the run ledger, active runs, the findings ledger and the stop file) is left out. If the copy fails, the worktree is kept instead of removed. The run's end message, its run detail and its finish notice say where the edits are. Every `git worktree remove` aidd runs now passes `core.longpaths=true`, so a checkout holding a path longer than 260 characters is removed whole instead of stopping partway with "Filename too long" (record remediation-20261219-a-run-that-ends-blocked-keeps-its-metadata-edits).

## [3.11.35] - 2026-12-17

### Fixed

- A worker of a full test run can no longer take the run's lock while `bun run test` is rewriting it, and then clear the live suite's fixtures. The lock was a file that `bun run test` rewrote just after starting `bun test`. A worker that read it mid-rewrite found it unreadable, treated it as a crashed run's lock, deleted it, took the lock and cleared the live suite's temp tree. Every later worker then stopped with "Another bun test for this repository is already running". In one full run, 612 workers stopped and only 4203 of 9410 tests ran. The lock is now held by the operating system rather than a file: a named pipe on Windows, or an abstract socket on Linux, where it excludes other runs in the same network namespace. When the lock's holder exits or is killed, Windows and Linux free the lock with nothing deleted by path. While any endpoint of that run is still live, another run can't take the lock or clear the run's fixtures, and when the holder was a coverage run that started the suite, the suite's `bun run test` takes the lock over. On macOS the lock is a socket file in `/tmp/aidd-tr`, and nothing deletes it automatically. When no process answers on that file, the next run stops, naming the file and saying to delete it. When the check can't tell, the next run stops and gives no removal advice.
- Each test process in a checkout now has to show it belongs to that checkout's run before it touches the run's fixtures. A worker is admitted only when the OS lists its run's lock holder and its own test phase. One that can't show this exits 1 without touching the fixtures and says why. A `bun test` started from inside a test in the same checkout is refused, and can't reach the outer run's fixtures. While the outer phase lasts, this holds even when the nested run is given its own temp folder or the test that started it has already exited.
- A test phase that fails to register now stops the `bun test` it started, and waits for it to exit, before the run clears its fixtures or releases the lock. The sweep that removes leftover temp trees from other checkouts first takes that checkout's lock, which also checks that no run of that checkout still has a live endpoint, and removes a tree only while it holds the lock. When the lock can't be taken, or the endpoint listing can't be read, the tree is left for a later sweep.

## [3.11.34] - 2026-12-17

### Added

- The **Milestones** tab can merge milestones. Tick one or more (or use Select all), pick the milestone to merge them into, and choose **Merge**. The merge keeps the target's place in the roadmap and moves the selected milestones' features to it. A completed feature it moves goes to an earlier milestone instead when its shipped version belongs there, and a feature in another milestone that depends on a moved one may move later. The preview lists the milestones that will be removed, each feature that moves with its reason (a merged feature reads "merged into <target>"), and any warnings, as a delete does, and nothing is written until you apply it. You can't merge every milestone away, or merge into a milestone that is part of the selection.
- `POST /api/v1/projects/:id/milestones/merge` takes `{milestones, targetMilestone, dryRun?, expectPlanToken?}`. A dry run returns the plan and a `planToken`. An apply must send that token, and is refused with 409 and `code: 'stale_preview'` when the roadmap, the plan or its warnings changed since the preview, or when a selected or target milestone is gone. A run in flight, or another process holding the project's checkout, is refused with a 409 that has no code, and the dialog stays open so you can try again. On a volume aidd can't prove is local, which includes every macOS volume, the apply is refused because it can't take the checkout, while the preview still works.

### Changed

- The control panel's milestone operations (create, edit, delete, reassign and merge, previews included) now run one at a time for each project, so two of them can no longer read the same roadmap and overwrite each other. Operations on different projects still run side by side.

## [3.11.33] - 2026-12-17

### Added

- `--hold`, with `--worktree`, keeps a coding run's work for review instead of merging it. A run that succeeds with commits keeps its `aidd/run-<id>` branch in a locked worktree, pins its base, head, branch, worktree and guarded paths (in a pin file under the Git common directory, written before the feature is marked held, and in its run ledger line), and stops as `held_for_review` (exit 77). Its feature is written back as `waiting_approval` with a held-for-review blocking context naming the branch and head. A held flailing run is kept the same way and still exits 75. A run with no commits writes its metadata back and removes its worktree, unless the worktree has uncommitted source changes. When aidd can't read the run's state, lock the worktree, save its evidence, write its metadata back or find its guard evidence, or the branch moved, the run is withheld instead: its worktree is kept, it is never held, and its ledger line says why. A hold that fails after the lock unlocks the worktree again. `--hold` needs `--worktree` and a coding run.
- `aidd land --project-dir DIR --run ID` lands a held run. Without `--apply` it checks and writes nothing, and prints the `--head` and `--expect-ref` to apply with. With `--apply --head SHA --expect-ref REF=SHA` it fast-forwards the checked-out branch under the checkout lease, only when no run is active and the checkout is clean, the ref and tip are the ones checked, the branch hasn't moved, the tip is an ancestor of the head, and the staged-reference guard allows the commits. It writes a journal under the Git common directory before the first change, moves the checked-out branch, and no other ref, with a compare-and-swap, and counts the landing only if HEAD still names that branch with the landed tree clean in the checkout (don't switch branches in the landing checkout while it runs: land then stops, records nothing and prints what it saw), records it once in `.aidd/landings.jsonl` as a flushed line it reads back, and then removes the worktree only when Git still registers it at the pinned path on the run's branch, at the head, locked as that run, and clean, and the branch only when no worktree has it checked out. When the run ledger line is missing, it lands from the pin file. An interrupted landing is finished by the next apply from one of three known Git states, and anything else is refused with the journal kept. Complete the feature afterwards with `aidd records change`.

### Changed

- The control panel shows a held run's feature as "Held for review on <branch>" in place of Approve and Dismiss, and its details list the branch, head and worktree. Approving it or changing its status inline is refused (409) until it is landed. A project report counts it as held.
- The runs table stores how each worktree run resolved (merged, held, withheld and so on). A held run, whatever its stop reason, and a run that stopped on any parked reason are treated as waiting for a person, so a pipeline never retries, auto-fixes or continues them.
- The worktree reaper keeps every worktree a run ledger line names, and keeps them all when it can't read the ledger. Removing or rolling back a run's worktree keeps one that is locked, unreadable, or present but not listed by Git.

## [3.11.32] - 2026-12-16

### Changed

- A consolidate-features run now folds findings and trims notes through `aidd records`, the same command seats use, instead of its own archive and write steps. The run builds the command from the running aidd's own source into the project's `.aidd/bin/aidd-records.js` and records the bundle's sha256 in its active-run record. From inside the run, the command accepts only a `fold` or a notes trim, and only after proving the caller is that run. A trim is an `--at`-pinned `change` that replaces one record's notes with another list of strings and changes nothing else, and its `updatedAt` must be the `--at` time. The run named by `AIDD_AGENT_RUN_ID` must hold the checkout lease, and be an ancestor of the calling process, under the same run id, pid and process start time. The caller must also be running this aidd's own build of the command, by the bundle's hash. The bundle stays in `.aidd/bin/` after the run. The apply takes its own claim beside the run's lease, so a second apply refuses. It checks the proof again, and that no other run is active, before writing and once more just before publishing. Every other caller, operation or extra run gets the refusal it got before, and `AIDD_EXT_RUN_ID` is never read for this. The run's agent can write `.aidd`, so this proof keeps out stray and forged callers but isn't a security boundary.
- A pinned notes trim archives the original under a folder named by its `--at` time, as a pinned fold does, because the new notes cite that path. The check now prints a pinned archive's path, so the note can be written before the apply.

## [3.11.31] - 2026-12-16

### Added

- `aidd records` now shows exactly what it will write. Under each file's before and after hashes, the check prints every changed field with its whole new value as JSON, so a record's full notes and spec text can be read before they are approved, and a control character shows escaped. Removed fields are listed by name, a roadmap mapping prints by its own path, and a findings-ledger change prints the lines it appends. If an earlier ledger line changed, or the old ledger didn't end a line, it prints the ledger's whole new content. A change to formatting or key order alone says so.
- `aidd records --at <time>` stamps every time an operation writes (`updatedAt`, `completedAt`, a note's date, a ledger event) with the given UTC time instead of the clock. A reviewed check and its later `--apply` with the same inputs and `--at` then print the same after hashes, so a review can bind to the exact bytes written. Under the flags to add, the check names the `--at` to keep. A malformed time, a rolled-over date or a time later than the clock is refused. A pinned `fold` archives under a folder named for its `--at` time, because its note cites that path, and refuses that folder if it already exists.

## [3.11.30] - 2026-12-16

### Fixed

- The native agent's bash tool now applies bash's quoting and escape rules to each word separately. Bash drops a backslash that escapes a character outside quotes and keeps a backslash inside single quotes, which Git for Windows reads as a path separator, so `git re\store 'src\..'` runs `git restore` on the repository root. The destructive-git check judged the command with every backslash dropped and with every backslash kept, neither of which is that command, and let it run. It now also judges each word as those quoting and escape rules leave it, so that command and the same forms of `git checkout --` and `git rm -rf` are refused, while `git restore 'src\x.ts'` stays allowed. The `.git`-directory refusal from 3.11.28 had the same gap (`r\m -rf '.git\index'` was allowed) and now reads words the same way. Its redirection targets are read by the same rules, so `> '.git'\x`, which writes the file `.gitx`, is no longer refused.

## [3.11.29] - 2026-12-16

### Fixed

- The write guard no longer passes a run whose commits git history can no longer show. A run or metadata-only pipeline step that amended the commit it started from, then expired the reflog and pruned, made the guard's committed-path check fail, and the guard read that failure as "nothing committed", so a committed write outside the allowed folders went unreported. That case now fails the run or step as unverified, the way an unreadable `git status` already did, and so does a run that leaves HEAD unreadable when it started with one. The same amend without the prune is still reported as a committed write. A repository with no commit at either end of the run is checked as before.

## [3.11.28] - 2026-12-16

### Fixed

- The native agent's bash tool now refuses, before the command starts, a command that writes to or deletes a `.git` directory. That covers a path with `.git` as a whole segment, in any letter case or through a glob that matches it, written to by an output redirection (`>`, `>>`, `>|`, `&>`, `&>>`, `<>`, or `>&` to a file), removed or written by `rm`, `rmdir`, `unlink`, `mv` or `tee`, the destination of `cp`, `install` or `ln` (and every operand of `install -d`), `dd of=`, or the start path of a `find` that deletes or runs one of these. So `rm -rf .git`, `rm .git/index` and an append to `.git/config` are refused. Options are read as GNU coreutils reads them, with grouped short options, long options and their unique prefixes, and `--`. Relative paths are judged from the command's folder and from each folder a `cd` in it reaches, so another repository's `.git` under a wider root is covered too. Reading `.git` (`cat .git/config`, `cp .git/config backup`) and names that only start with `.git` (`.gitignore`, `.github`) stay allowed. This is a check on the command's text, not write isolation: in-place editors (`sed -i`, `perl -i`), `truncate`, `touch`, `mkdir`, `chmod` and `chown` on `.git/`, any other program, paths produced at runtime, and a `find` that reaches `.git` only through its predicates or by descending into it (`find . -delete` at the top of a repository) are not covered.

## [3.11.27] - 2026-12-16

### Fixed

- In a metadata-only pipeline session, every hook of a step is now checked against the `.aidd/` write boundary on its own, not just the step's dispatch. A pre-hook that writes outside `.aidd/` stops the step before it dispatches, and a post-hook that does stops it before the step is recorded as passed. Hooks on a `recipe-ref` step are checked too. A hook that writes outside and then fails still counts as a boundary failure, including when it runs inside a nested recipe.
- A boundary failure now stops the whole session. Neither `onFailure: continue`, a retry, nor auto-fix runs past it, at any depth of nested recipes, and a session restarted afterwards stops at the same place instead of carrying on. Before, `continue` or a retry could run the next step after a write outside `.aidd/`.
- A boundary failure is recorded on the step as soon as it is known, so a restart of the web app before the step finishes can't lose it. A step that was still owed its boundary check when the web app stopped, during a hook or a `shell` dispatch or just after one, is failed as unverified on restart rather than resumed. A check that cannot run at all fails the step the same way.
- In any pipeline session, a managed step whose own CLI stopped at its write allowlist (exit code 76) is now treated as a boundary failure: it is not retried, auto-fix does not run, and `continue` does not pass it, so the session stops there. This includes a run the panel re-attaches to after a restart.

## [3.11.26] - 2026-12-16

### Fixed

- When a run's process has died and the panel cleans up the worktree it left behind, at startup or in its sweep, the cleanup now checks what the worktree holds before deleting anything. It keeps the worktree and its branch when the worktree has uncommitted changes, when its checked-out commit or its branch has commits that are not in the project's HEAD, when an iteration log, with its JSON record where there is one, has no matching pair in the project's `.aidd/iterations`, or when the folder is not one of the project's linked worktrees. It keeps them too when any of these can't be checked, including a git check that takes longer than 10 seconds. Immediately before asking git to remove the worktree, without forcing it, the cleanup checks again that it is still at the commit that was checked. The branch is deleted only at the commit that was checked, and only when no worktree lists it as checked out. Other worktrees' registrations are left alone. The failed run's error message, as saved and as shown live, says where a kept worktree is, on which branch and why. When cleanup stopped part way, the message says so, with git's own message, and says that part of it may already be gone.

## [3.11.25] - 2026-12-16

### Fixed

- A native run that the scheduler starts for an occurrence with no project, such as the daily log review or news digest, can now read and write across the applications root instead of only its own `data/scheduled-no-project` folder. The scheduler passes the new `--tools-root` flag for those launches only, and the panel refuses that flag in a run's extra arguments, so a run started any other way keeps its project as its boundary. Every other shell-policy refusal still applies.
- Under that wider boundary, the shell policy refuses, before it starts, a command it recognizes as writing another repository's history, however git is pointed there: `-C`, `--git-dir`, the `GIT_DIR` variables, `cd`, or a wrapper such as `env -C`. Git processes the run starts also inherit a reference-transaction hook that refuses an accidental branch, tag or HEAD update outside the run's own repository, while that repository's own hooks still run. The hook is a guard against accidents: it does not stop a program set on getting past it. Such a run needs Git 2.54 or later, which supports config-defined hooks. Before each command, the git its bash runs must confirm the run's own repository and the hook, each check within 10 seconds; otherwise the command is refused and does not run.

## [3.11.24] - 2026-12-16

### Fixed

- `dependency-updates --apply` now refuses while a held package resolves a version other than the one it is held at, even when there is nothing to update. Before, a run with no eligible update reported "no update to apply" and exited 0 without checking the holds, so the drift went unnoticed. It now exits non-zero, writes nothing, and the report says why.

## [3.11.23] - 2026-12-16

### Added

- A new bundled skill, `dependency-updates`, reviews the dependency updates a project can take. It writes `.aidd/reports/dependency-updates-YYYY-MM-DD.md` with each proposed update (patch, minor or major), the packages held, the newer majors it skipped, and the project audit's findings, saying whether the audit completed or could not run. A range moves to the newest version it allows and an exact pin to the newest stable release in its major; `--include-major` takes the newest stable release for both, and a prerelease is never chosen. With `--apply` it edits only those specs, refusing if a manifest or the lockfile already has changes, runs `bun install`, and checks every package resolved as planned. It then runs the project's `check-deps`, fast gate and test script, and makes one `chore(deps):` commit of only the files it changed, and only when the tree was clean beforehand, everything passed, and the checks changed nothing else. Otherwise the update stays in the tree, uncommitted, as it does when the project has no fast gate or test script to run. Spernakit-derived projects keep exact versions, and other projects keep each spec's own style. It does not replace the `dependencies` skill.
- A new setting, `dependencyHolds`, names packages `dependency-updates` never bumps at any level, each with the version it is held at and a reason. A project that already resolves a different version is listed under Hold mismatches, and `--apply` refuses until that is settled. The skill reads it from the user-level config whatever project it targets, and `--skip <package>` adds a hold for one run.

## [3.11.22] - 2026-12-16

### Added

- A new bundled skill, `catalog-usage`, lists every bundled recipe and skill with whether anything in the repository references it, and whether only one recipe or only the docs use it. Each item gets a suggestion, keep or document as a specialist, with a one-line reason. The report goes to `.aidd/reports/catalog-usage-YYYY-MM-DD.md`, and the skill retires, renames and disables nothing. The panel cannot yet prove that its launch history is complete, so the report's launch counts and last-launched dates read `unknown`, its header says why, and it marks no item a candidate for retirement.

## [3.11.21] - 2026-12-16

### Added

- The Director now recommends a feature coverage audit for each project that has no feature coverage report, or whose newest one (`.aidd/reports/feature-coverage-audit-YYYY-MM-DD.md`) is 30 or more days old. The fleet summary gives each project's report age in days, and the suggestion names the new `feature-coverage-audit` recipe, which runs the audit with `--apply`. A project audited in the last 30 days never gets the suggestion, even when the model proposes one. The audit rewrites feature records, so the Director never launches it, in a cycle or from chat. Cycle auto-launch refuses it even when `director.suggestions.autoLaunch.allowedRecipes` names it. Director chat refuses it before claiming the suggestion, so it stays pending and a person starts it with **Launch**. Launch, and the API route behind it, are unchanged. A client that calls that route with your own credentials, such as the MCP `launch_suggestion` tool, is outside this guarantee.

## [3.11.20] - 2026-12-16

### Fixed

- aidd's release checks now read a changelog version heading whose label has a link defined for it, as Keep a Changelog writes with lines such as `[3.1.0]: https://…` at the foot of the file. Before, such a heading, `[Unreleased]` included, was skipped. The version check then read an older version and blamed VERSION and package.json, though nothing wrong could ship. Version parity, the release notes, the fresh-release check and the mention check all read the heading as they do one without a link. The release notes also stop where those link definitions begin, so they no longer pull them in when the changelog has only one version. A definition that the notes' own text uses is copied after them.

## [3.11.19] - 2026-12-16

### Fixed

- When merge-back refuses to land a run because commits would bring staged skill references into the project, the run now says so and says why. Before, it parked as an ordinary merge conflict, and its summary told you to resolve the run branch by hand, when there was nothing to resolve. It now stops with its own reason, `staged_reference_landing_refused`, shown in the run history as "Parked: staged reference". Its summary and its line in the run ledger name every offending commit and path, and say where each commit came from: the run branch, or the scratch merge aidd builds when the project branch has moved on. The scratch merge is named as the conflict resolver's only when the resolver made it. Git's own merge can bring a staged path too, for example by moving a file the run added into a folder the project renamed. The advice fits each case. For a run-branch commit, drop the staged copy from that commit and then merge by hand. For a scratch-merge commit, which was discarded with its scratch worktree, merge the run branch by hand and keep the staged copy out. The summary also says the project branch was left untouched and gives the preserved worktree's branch and folder. As before, the run exits 77, its metadata isn't written back and the worktree is kept. If git can't list the run branch's commits to tell where a commit came from, the run is blocked rather than guessing.

## [3.11.18] - 2026-12-15

### Fixed

- aidd's release step now refuses release notes that would mention someone on GitHub. GitHub turns a bare `@name` in a release description into a mention of that account: it links it, notifies it and lists it among the release's contributors. Before the notes are written, the whole changelog is checked, older entries and link text included, and then the notes themselves. Each bare `@name` is reported with the version it sits under and its line. Nothing is written, and the Release workflow stops before it creates the GitHub Release. The tag itself already exists by then. Code spans, code blocks, email addresses and paths are left alone, matching the rule Summon uses. `--check` still checks version parity only.
- Nine scoped package names in older changelog entries, such as `@tanstack/react-query`, are now in code spans, so they no longer read as mentions.
- The version check, the fresh-release check and the release notes now find the changelog's version headings the way Markdown reads them. A line shaped like a version heading inside a code block, such as an example under Unreleased, no longer counts as one. It used to be able to make the version checks read the wrong version or report a duplicate entry, or start the release notes partway through that example.

### Changed

- Release tooling has two new development dependencies, `mdast-util-from-markdown` 2.1.0 and `@types/mdast` 4.0.4, the same versions Summon uses. Neither ships with aidd.

## [3.11.17] - 2026-12-15

### Fixed

- Setting up a new project on a drive that can't make hard links, such as one formatted FAT or exFAT or a network share that refuses them, now explains what went wrong. aidd adds the project's package.json with a hard link so that it never replaces one already there. When the drive refused that link, aidd stopped with only the raw system error. Now it names the project folder, says the drive refused the link, and says what is left: the root scaffold files are in place, but package.json and aidd's metadata files were not written. Run it again after moving the project to a drive that supports hard links. A package.json that already exists is handled as before.

## [3.11.16] - 2026-12-15

### Changed

- The feature-review sweep no longer adds or asks for a `verificationEvidence` field on audit findings. aidd's finding contract has no such field: a finding's evidence goes in its description, as a `Verified:` line. Before, the sweep copied the text after "Verified:" into a new field on open findings and listed every completed finding without one as a manual follow-up. Its report also loses the "Backlog semantic fixes" count, which only ever counted that copy. A record that already carries the field keeps that field's value and place; the sweep can still tidy the record's other fields as before. The feature-review-all skill now says evidence goes in the description.

## [3.11.15] - 2026-12-15

### Fixed

- A project's own Diary tab no longer loses its "could not be read" notice after the Diary page has scanned the other projects. When a project dropped out of the all-projects listing, the panel threw away its list of unreadable diary files but kept the time it last scanned it, so for the next 15 seconds that project's tab showed nothing. It now keeps both together: the Diary page still leaves out a project that's no longer listed, and its own tab keeps showing its notice. A project that comes back into the listing shows on the Diary page again straight away.

## [3.11.14] - 2026-12-15

### Fixed

- A project diary entry whose frontmatter doesn't parse is now reported instead of shown without its summary and phase. Before, a value such as `summary: 'Phillip\'s'` (a backslash doesn't escape a quote inside single quotes in YAML) made aidd quietly drop the whole frontmatter and list the entry under its heading as if nothing were wrong. Now the Diary page and each project's Diary tab show a notice, "N diary files could not be read", naming each file (with its project on the Diary page) and why, and a project whose diary folder can't be read at all is listed first, as that folder. It appears on the next scan of the diary files, within 15 seconds. An entry whose frontmatter date disagrees with its file's path, which used to vanish from the panel the same way, is listed there too. A file that merely opens with a longer dashed line still reads as having no frontmatter. The diary-entry skill's final check now parses the written frontmatter and says to fix the quoting (`''`) and check again.

## [3.11.13] - 2026-12-15

### Fixed

- A coding or skill run no longer gets the reference files aidd copies in for it accepted into its own commits. Before, those copies under `.aidd/docs/` and `.aidd/skills/` were committed whenever the project's own `.gitignore` didn't hide them. aidd now lists each copy it writes in the repository's own `info/exclude`, so `git add` skips it, and it checks before the agent starts that the project's ignore rules really hide every copy. If a `.gitignore` rule would still show one, the run doesn't start, and the message names the file and the rule. A reference the repository already tracks is left exactly as it is. A new project that aidd sets up with `--init-git-after-scaffold` gets the same protection as soon as its repository exists, before the agent starts. If a run's own commits still add, change or delete a staged copy, the run ends with exit code 80 and names each file and commit, and a worktree run's changes aren't merged. In a worktree run every commit on the run's branch is checked, merges included, and a commit, branch or list of commits git can't read ends the run with exit code 80 too. Merge-back then takes only the exact commit that was checked, and checks again every commit the project's branch would gain, including a merge commit written to settle a conflict. If the run's branch has moved on since, or that check fails, the run parks with exit code 77 and the project's branch is left untouched. aidd doesn't rewrite those commits.

## [3.11.12] - 2026-12-15

### Changed

- check-features now reports a feature record whose `createdAt`, `updatedAt` or `completedAt` doesn't parse as a date, and one whose `createdAt` is later than its `updatedAt`, beside the existing check for a stamp more than 10 minutes in the future. On a record the Spernakit template seeded (one with `spernakit_version`), these two are warnings instead, because a derived app can't edit that record. A `completedAt` earlier than `createdAt` is still accepted: `createdAt` dates the record and `completedAt` the work, so a record written after the work can show it finishing first.

## [3.11.11] - 2026-12-15

### Fixed

- When a run completes a feature, aidd now checks each file it adds to the record's `affectedFiles` against the disk, even when the file's name contains glob characters such as `[` or `*`. Before, a file such as `src/file[1].ts` that one of the run's commits added and a later one deleted stayed on the list, because the name looked like a pattern. A pattern the record already lists, such as `skills/*/SKILL.md`, is still kept as written. A listed file of that kind is now dropped once the run's own commits show it deleted, and a deletion never adds a file to the list.

## [3.11.10] - 2026-12-15

### Changed

- When a coding run completes a feature and ends successfully, aidd now dates the record and lists its files itself, instead of keeping whatever the agent wrote. `completedAt` and `updatedAt` take aidd's own clock, so a guessed or future date no longer stands. `affectedFiles` keeps its existing entries, adds the files that feature's own commits changed, and drops any listed path that is no longer there. A listed glob is kept as written. In a shared checkout, a changed file counts only when the run is on record as touching it, so another session's commit landing during the run adds only files the run itself wrote or named. In a run worktree, every file in the feature's commits counts. A completion that changed no file aidd can attribute keeps no list, and check-features still warns about it. A run that fails, stops, parks or flails leaves both dates as the agent left them. In a worktree run the change reaches the main record only through a successful merge, and the run summary says the fields were staged until then. The coding and in-progress prompts now tell the agent to leave these three fields to aidd.

## [3.11.9] - 2026-12-15

### Fixed

- `check:scaffold` now tests the scaffold the way a new project gets it. Before, it ran the scaffold's own `smoke:qc` only where the scaffold sits inside aidd, where its frontend resolves packages through aidd's own install, so a scaffold that only worked inside aidd's tree still passed. After that in-place run, it now copies the scaffold into an empty folder outside aidd, leaving out `node_modules` and any `bun.lock`. It runs a plain `bun install` there and then the copy's own `smoke:qc`, and removes the folder whether the check passes or fails. A failure says which side broke: where the scaffold sits, or in the fresh copy. An install that times out or can't reach the package registry is named as such, with Bun's own message. The install resolves whatever the registry publishes that day, so the full gate no longer replays a cached pass of this step. The fast gate is unchanged. The check takes `--root <dir>` to run against another tree.
- The initializer prompt and the quickstart's Create Fresh lane now say to run `bun install` before a new project's first `smoke:qc`. They say to run it again after copying a newer scaffold over a project that was already installed, because the earlier lockfile won't list workspaces the newer scaffold adds.

## [3.11.8] - 2026-12-14

### Fixed

- The feature-review sweep reads each record path as that exact path. Before, a path holding `*`, `?`, `[` or a leading `:(` was handed to git as a pattern, so a record naming `src/[ab].ts` could be judged on `src/a.ts`'s newer commit. A path naming a folder still covers the files under it.

## [3.11.7] - 2026-12-14

### Fixed

- The feature-review sweep no longer mistakes a failed `git log` for a file with no history. Before, a git error while reading one of a record's own files looked the same as a file nobody had committed, so the sweep could judge the record on its other files alone and call it current. Now a record with any own file git couldn't read is listed as not checked, and the reason names the file and git's exit, such as "git exited 128" with the first line of its error. A failed read is asked again on the next lookup rather than remembered, and a file with no commits is still reported as before.

## [3.11.6] - 2026-12-14

### Fixed

- A `consolidate-features` run now checks that it hasn't lost an open finding. aidd notes every audit and remediation finding before the run starts, including ones whose record already fails to load, and checks them again after each iteration and at run end. A run that is killed or crashes before a check skips that check. If a check finds that the run removed a finding, broke its record, or marked one completed that wasn't eligible to fold, the run fails. A run that would otherwise have succeeded or stopped as flailing exits with code 79; a run that had already failed, a timeout's 124 for example, keeps its own code, and the finding is reported beside it. Either way nothing is awarded, aidd makes no commit and restores nothing, and a pipeline neither retries nor auto-fixes the run. The run summary names each finding and what happened to it, and lists any commits the agent made itself, which stay as made. It says where the findings' start bytes were saved under `.aidd/reports/consolidation-guard/<runId>/`, or that they could not be saved and why. Recover from a saved copy within 7 days if a cleanup prunes `.aidd/reports/`. aidd never overwrites a saved copy or follows a link to write one. A pipeline decides this from a field aidd writes in the run's own ledger line, never from summary text, so an agent can't trigger or dodge the stop by what it writes.

## [3.11.5] - 2026-12-14

### Fixed

- A run no longer stops before its first iteration because an earlier run left UTF-16 test files in the project's `.aidd/runtime` folder. The check that refuses UTF-16 prompt files now skips `.aidd/runtime`, as it already skipped audit reports, iteration records and responses, because nothing there is put into a prompt. A UTF-16 file anywhere a prompt does read, such as a feature record or the project's root `AGENTS.md`, still stops the run.

## [3.11.4] - 2026-12-14

### Changed

- The audits that describe aidd's own quality gate (QC_PIPELINE, BUILD_OUTPUT, CODE_QUALITY, DEVOPS, HYGIENE, REFACTOR, SPERNAKIT, TECHDEBT and TESTING) now point at the gate aidd runs today: smokestack's shared runner, `scripts/smokestack/smokestack.ts`, with its steps, cache inputs and fast subset in `scripts/smokestack/smokestack.json`. They no longer cite the scripts that runner replaced, which are removed. QC_PIPELINE also says that a guard against a concurrent test run has to run even when the test step replays from the cache, since a guard inside a cached step is skipped with it.

## [3.11.3] - 2026-12-14

### Changed

- Updated dependencies to the versions Phillip approved for the 2026-12-13 cycle (#95649): bun-pty 0.6.3, which runs every aidd terminal session; croner 11.1.0 (backend); react-router 8.5.4, `@tanstack/react-query` 5.108.7, lucide-react 1.91.0, tailwind-merge 3.7.3 and the Geist and Space Grotesk fonts 5.3.1 (frontend); vite 8.4.2, `@vitejs/plugin-react` 6.3.1, eslint 10.17.0, typescript-eslint 8.75.0, knip 6.56.0 and other tooling. TypeScript stays on 6.0.3 and puppeteer on 25.17.0. A new project's scaffold pins the same tooling versions as the root, and the third-party licence and notice files list the new versions.

### Fixed

- An interview question whose answer attempt fails is no longer marked answered. When the agent exits with an error, hits a rate limit, or finishes without answering (including leaving the answer file as an empty template), the run stops after that one attempt, puts the response files and the questionnaire index back as they were, and names the question and the reason it stopped. The question stays Pending, and the next interview asks it again.

## [3.11.2] - 2026-12-07

### Fixed

- When an apply operation from `aidd records` fails while publishing and the restore from the archive is confirmed, the command now tries to remove every stage file instead of stopping at the first one it can't remove. It still reports the publish failure and the confirmed restore, and then lists each stage file still there, since the next apply refuses while one remains.

## [3.11.1] - 2026-12-07

### Fixed

- When an apply operation from `aidd records` fails, it now reports the failure that happened. A stage file whose handle also fails to close, or a stage that won't come out after a confirmed restore, no longer replaces the original error.
- If archiving or staging fails and the cleanup can't remove everything the apply created, the command reports the original failure and lists what was left behind, instead of stopping at the first thing it couldn't remove.
- A folder the apply created is removed only when it is empty. One that still holds anything, such as a stage left inside it or a file another writer added, is kept untouched and listed as left behind.

## [3.11.0] - 2026-12-07

### Added

- `aidd records` changes a project's `.aidd` records through one command, so records no longer need a hand-built kit for each change. It has five operations:
    - `intake` files a new record together with its roadmap mapping.
    - `change` sets or removes named fields, appends notes, applies a JSON merge patch or moves a record to another milestone, and leaves everything else in the record as it was.
    - `close` marks a record completed and passing, with its shipped version and a dated note naming the merge commit.
    - `fold` gives a completed finding's target the merged spec, then removes the finding and its mapping.
    - `remove` removes a record and its mapping.
- Without `--apply`, `aidd records` checks the change, prints each file's before and after SHA-256 and the check-features result, and writes nothing.
- With `--apply`, it refuses while an aidd run is active in the project. It also refuses unless every file it will write is named with `--expect` and still has that hash, or is still absent.
- Before it writes anything, `aidd records` validates the whole result with check-features' rules and checks each file's layout. Only then, holding the checkout lease, does it refuse on an active run or on a file that differs from what it read. Next it copies each existing original to `.aidd/reports/records/<date>-<operation>-<id>/`, with a manifest that also lists the files that didn't exist yet, and stages each new file beside its target. It then checks all of that once more and publishes all or none.
- If a write fails, `aidd records` restores what it already published from the archive and names the failed file. A file that can't be read back counts as a failure. If the restore can't confirm a file, it keeps the archive and the stages, and names each unconfirmed file with the steps to finish by hand. `docs/reference/what-aidd-modifies.md` describes the command and what it changes.

## [3.10.13] - 2026-12-04

### Changed

- `devdiary-update` now keeps the shape of the dev story as Phillip rewrote it on December 3, 2026: eight `## Part` sections, a `## Where things stand` snapshot and a dated footer, in his first person. A run that finds a milestone adds paragraphs to the last Part and moves the end of its date range, and never adds a Part: when the material looks like a new era it asks him in the report. Every completed scan refreshes the snapshot's unfinished work and public versions, the opening's span and diary file counts, and the footer, and leaves every other line as written. It no longer inserts dated `###` sections before `### What I actually learned`, a heading the rewrite removed.

- Two of aidd's gates now tell the smokestack runner when they skip, so a skipped run is no longer counted as a pass. `check:credential-disclosure` skips when there are no retained artifacts to scan, and `check:web-db-integrity` skips when the panel database doesn't exist. Each entry point now reads `SMOKESTACK_SKIP_REPORT` once at startup, removes it from its environment, and writes the reason there when the run skips, as gate-conventions.md asks. Run by hand, each behaves as before. `findMissingDistAssets` moves from `scripts/postinstall.ts` to `scripts/lib/dist-assets.ts`, unchanged. `check:source-install` used it from postinstall.ts, which made the gate appear to print postinstall's own `[SKIP]`, though it never skips. With these changes smokestack's GC5 check finds no aidd gate that hides a skip (record gc5-skip-half-becomes-a-finding; Phillip #81957). Postinstall behaves exactly as before.
- The released-migration test now pins migrations 0011 to 0014 as well, which v3.5.0 to v3.7.0 shipped, so editing one of them fails the test as editing 0001 to 0010 already did. The release checklist adds a step to pin each migration a release ships for the first time.
- Three pieces of dead code are gone, with nothing behaving differently: two parameters their functions never read (`createStateMove`'s plan and the AI call log's rotation directory), the database handle `WebContext` carried but no route or service read, and the data-movement trace's private copy of the byte-size formatter, which now uses the shared one.
- More dead code is gone, again with nothing behaving differently. 39 values in `scripts/` and `shared/` that only their own file used are no longer exported. Eight functions and one module that only tests called are removed, and their tests now exercise the functions production calls: the backend copy of the reasoning-effort resolver, `isAllowedOrigin`, `nearestRankPercentile`, `declaresNumericScore`, `evaluateProjectImplementationState`, the two run-ledger readers `gatherLedgerRunIds` and `gatherLocalRuns`, `complexitySignalsForFeature`, and the metadata-only guard module. knip's config drops three font-package ignores it no longer needs.
- `JsonTree`, `LaunchForm` and the project page's local run history (`LocalAiddHistoryPanel` and its seven private files) move out of `components/shared` to the one page that uses each. The run outcome and final-check helpers stay shared, since the Runs pages and the diary read them too.

- The package `homepage` now points to aidd's project page on beazley.org, which links on to the repository. `repository` and `bugs` still name the GitHub repository and its issues.
- `docs/reference/what-aidd-modifies.md` now lists the two kinds of commit aidd makes itself. At run end, aidd commits roadmap and feature records that changed during the run, whoever changed them, as `chore(aidd): record run metadata`, wherever Git still sees them (a record that is still tracked counts even if `.aidd/` is ignored), and holds back if anything at all is already staged. A coding run with `--worktree` that succeeds, or stops as flailing after committing work, merges its branch back, only into a clean tree, fast-forwarding from a merge made in a scratch worktree, and parks with the branch kept when it can't. `docs/reference/artifacts.md` keeps "no `.aidd/` path is committed" as the policy and says what aidd does in a repository that still tracks records.
- `docs/reference/what-aidd-modifies.md` no longer says provider keys reach only backend CLIs. That holds for recipe shell steps, but the project's own commands aidd runs inherit the environment aidd started with, less its own two tokens: the audit dependency install and its lifecycle scripts, the recovery gate, an app's start and stop scripts, a template's init command, and its `git` commands and hooks. A new section names them and says a key kept in that environment reaches them, while a key only in the config file does not. `configuration.md` links to it from "Credentials In The Environment".
- `docs/reference/what-aidd-modifies.md` now says where aidd installs no Git hooks. It read as though every repository got the push guard and the commit leak guard, but aidd installs neither in a repository with commits that ignores `.aidd/` (the standard, so most existing repositories), one whose history deleted the hook, one whose run allowlist excludes the hooks folder, and one with hooks of its own. It also names the folder the hooks now live in, `scripts/smokestack/hooks/`, rather than the old `.githooks/`, and says the push refusal for agents applies only where that hook is installed.
- A failing git step in the pre-existing-paths test fixture now says why. The fixture ran `git init` without checking it, and reported only git's error stream, so when a full run failed at the fixture's first commit the message was empty, and what went wrong is still unknown. Git reports some failures, such as "nothing to commit", on its normal output alone. The fixture now checks `git init`, and a failed git step reports its exit code with both streams.
- The test suite can no longer read your aidd profile or use your provider keys. One test drove the real CLI, which read `~/.aidd/config.json` and `ZHIPU_API_KEY` from your environment and sent a real run summary to the provider during a test run. `bun run test` now gives every test process an empty profile under the suite's temp tree, holding only a test git identity, and removes every key, token and provider endpoint variable from the environment it passes on. A run whose profile isn't isolated fails before any test starts. A direct `bun test` can't isolate itself, so it now refuses to start when it could reach your aidd profile or a key in your environment. Run focused files with `bun run test <file>` instead. Three validate tests that created `data/run-logs` in the checkout now give the CLI a log path under the temp tree.
- The test suite no longer leaves fixture repositories in the aidd checkout. Two shared test helpers and 18 test files built their fixture roots in the repository root, so an interrupted run left folders such as `.tmp-orchestrator-tests-work-results` there until that suite ran again. Every fixture root now lives under the suite's own temp tree, which each run sweeps at its start. `bun run test` also fails a run that leaves any new entry in the repository root, apart from the coverage folder it was told to write, and a test checks that no file under `test/` builds a `.tmp` path in the checkout.
- `document-changes` and `spernakit-dance` are back under the skill catalog's 500-line limit, with nothing they say changed. `document-changes` moves its patch-milestone rules, its anti-pattern table and the README version-line definition into `references/`, and `spernakit-dance` moves its resume rules into `references/checkpoint.md`. Each move leaves a pointer where the text was. The two skills had grown to 546 and 509 lines in 3.9.18 and 3.9.19, which left the full test suite red.
- The released-migration test now also pins migrations 0015 and 0016, which 3.10.7 is the first release to ship, so editing either one fails the test.
- A release's GitHub notes now cover everything since the last published release, not only its newest patch. `bun run release:notes -- --since <version>` renders every changelog section above that version's heading, and the Release workflow passes the release marked Latest. It refuses a version the changelog doesn't name. Without `--since`, the notes hold the newest section, as before.
- The guides, references and `--help` now match what this release does. `--help` lists `aidd leases` and says `--write-allowlist` reverts and retries only in a run's own worktree. The terminal and Discard are documented as needing the web token from every caller. Updating from v3.7.0 now says to let runs finish first, because the lease layout changed. The rest covers the credential-file refusal, the lease files, the boot-time app restart, the macOS limit for editing runs, native's rest after zai's weekly limit, the ten feature warnings, and where no-project scheduled tasks run.
- The changelog now records changes that shipped without a line: the 3.9.1 interface fixes, PowerShell policy, hook layout, milestone placement and release-check changes, the scaffold pins, and the 3.9.10 advisory query. The note that Git ignores `data/scheduled-no-project/` moved from here to 3.9.28, the release that shipped it.
- aidd's Bun baseline is now 1.4.5. aidd's root, backend, cli, frontend and shared manifests and the scaffold's root manifest pin `packageManager` to `bun@1.4.5` with `engines.bun` at `>=1.4.5` (the scaffold's frontend workspace declares neither and runs under its root), every `@types/bun` is 1.4.5, and the README, the quickstart and the DEPLOYMENT, DEVOPS, SPERNAKIT and TS_STANDARDS audits say so. SECURITY still names Bun 1.4.2+, which remains a true minimum: it is the one audit with a measured score, so its text changes only with its next benchmark run.

### Fixed

- `bun run check:dead-code`, and so the full `smoke:qc`, passes again. 3.10.1 exported the advisories folder under two names, which knip reports as a duplicate export; it is now exported once.
- A temp folder Windows still holds at the end of a test no longer fails the full test run. The scheduled no-project tests failed aidd's full gate twice under load, each time because their temp folder was still busy after cleanup's retries. What held it wasn't identified. Their cleanup still fails when a run process the test started is still alive, when its database won't close, or on any unexpected removal error. Otherwise, a folder that is still busy is left and logged. `bun run test` treats its own temp folder the same way at the end of a run, without changing the run's result, and always releases its lock. The next run in the same checkout tries to remove anything left before its tests start, and fails if it is still locked then. Three consecutive full test runs then passed, 8245 tests each.
- Two audit setup tests no longer fail the full test run just because the machine is busy. Their setup budgets, 6 s and 2 s, were smaller than setup takes under full-suite load: about 9.6 s in one gate, and in another the 2 s deadline fired before the test's setup had written the process marker it checks. The budgets are now 20 s and 10 s, and each test still checks the same deadline behaviour: execution gets only what is left of the budget, and a setup that really times out stops what it started. Each run prints the times it measured.
- A fresh aidd project now starts as a working package (record remediation-scaffold-fresh-app-contract). Its `package.json` is private, at 0.1.0, and named after the project folder in a form npm accepts: lowercase, with spaces and other characters npm refuses turned into hyphens, and `-app` added to a name npm reserves, such as `node_modules` or a Node built-in. The scaffold now ships a small React 19 frontend on Vite with the React Compiler, which shows the project's name, together with the `tsconfig.json` and `package.json` its lint config already expected, and the project's own gate type-checks and lints it. `bun run dev` starts that frontend, and the first run is told to change `dev` once the project has a backend. `.gitignore` now ignores `.env.*` files too, keeping `.env.example` tracked. `check:scaffold` refuses a scaffold that loses its private flag or 0.1.0, gains a name, or declares a frontend package at a version aidd's own frontend doesn't use.
- When aidd scaffolds a fresh project, it now copies the root scaffold's files and folders first and writes the named `package.json` after them, never over one that is already there. A retry after a failed run fills in a folder that run left half copied without overwriting anything in it, and the manifest is published in one step that fails rather than replace an existing `package.json`. A project that already has its own `package.json` skips this root scaffold copy.

## [3.10.12] - 2026-11-30

### Fixed

- A project whose maturity checklist is fully complete is no longer treated as one that hasn't started. A complete checklist and a score that was never computed both had no current stage, and each screen read that differently. So:
    - the Director lowered a complete project's High audit findings to Medium;
    - the dashboard showed "Not started" beside "Nothing outstanding";
    - the project card and detail page called a score that was never computed "Complete".
- Every project's maturity now says which of three states it's in: complete, a first gap, or unavailable. Every surface reads that state:
    - the Director defers audit work only for a gap below the engaged stage or an unavailable score;
    - the labels read "Checklist complete", "First gap: {stage}" or "Unavailable";
    - an unavailable score never shows as 0%. The fleet average counts only projects with a score and says how many are unavailable, the rows list known gaps first, and sorting the projects list by maturity puts unavailable last.
- The projects filter's complete and incomplete options follow the same state.

## [3.10.11] - 2026-11-30

### Changed

- The panel's one-year retention now covers Director and scheduled-task history too. Before, it removed only finished runs, pipeline sessions and invocations, so Director chats, cycles with their suggestions, and scheduled-task occurrences built up for good, along with each cycle's working files in `data/director/`. Now, once a year has passed:
    - a finished cycle is removed with its suggestions and its files: context, fleet summary, output and agent input pages;
    - a Director chat idle that long is removed with its messages;
    - a finished scheduled-task occurrence is removed with its target snapshot.
- Some of that history is kept past the year:
    - a cycle whose automatic launch is still owed, or that has a suggestion being launched;
    - a chat that a message or a cycle is still using: a message holds its chat until its reply is saved, and a cycle holds the chat that asked for it until its last notice is posted.
- A cycle's files are removed before its record, so a file that can't be removed keeps the record for the next sweep. Nothing is removed through a `data/director` that is a link or junction, or that resolves outside the data folder.
- The Telemetry page's privacy note and `docs/reference/what-aidd-modifies.md` say what the 365 days now cover.

## [3.10.10] - 2026-11-30

### Changed

- Settings' Source Control panel loads sooner when a provider is slow to answer. aidd checked whether you're signed in to GitHub, then GitLab, then Azure DevOps, one after another, so a slow check held up the ones after it, by up to 7.5 s when all three timed out. Each provider now runs its own version check and then its own sign-in check, at the same time as the others. A provider whose version check fails, times out or finds nothing installed still gets no sign-in check. The commands, the 2.5 s limit for each and the order of the rows are unchanged.

## [3.10.9] - 2026-11-30

### Fixed

- A native run on Zhipu now ends when Z.ai refuses the call, instead of backing off and retrying it as a rate limit. Z.ai sends several refusals as HTTP 429, the status it also uses for rate limits: 1113 (no balance or usage bundle), 1309 (Coding Plan expired), 1311 (model not in the plan), 1314 (enterprise package expired) and 1315 (a key limited to another package). aidd now reads the code from the response's error body, and a run that gets one of these ends with the code and Z.ai's message, since no wait clears it. Z.ai's wording for 1309 says the plan is "temporarily unavailable", but such a run ends anyway. The 5-hour limit (1308), the weekly limit (1310) and any other 429 keep their handling, and another provider's 429 is unchanged.

## [3.10.8] - 2026-11-29

### Changed

- The native backend's `zhipu` provider now calls Z.ai's general API, `https://api.z.ai/api/paas/v4`, by default, instead of its GLM Coding Plan endpoint, `https://api.z.ai/api/coding/paas/v4`. So does direct AI when it uses `zhipu`. Z.ai's subscription terms keep Coding Plan quota to the coding tools it lists and rule out calling the model API from your own application, and aidd's native loop isn't on that list. **This affects only runs that used the default:** a `baseUrl` you set yourself still wins. If the native loop ran on a Z.ai key without one, its calls now go to the general API, and Z.ai's API key guide says how each key is billed there. A key labelled Compatible gets standard API billing, from a usage bundle or your account balance, even while Coding Plan quota remains. A Standard or Coding Plan key issued since 16 October 2026 keeps its own billing type on any endpoint, so a Coding Plan key may be refused or still draw on a plan whose terms don't cover the native loop. Some refusals can come back as HTTP 429: Z.ai's error codes list 1113 (no balance or usage bundle) and 1315 (a key limited to another package) as 429, while 1220 (no permission) is 403, and Z.ai doesn't say which a Coding Plan key gets on the general endpoint. In a native run, aidd's orchestrator still treats a Zhipu 429 as a rate limit, so it can back off and retry within the run's budget instead of failing (an exhausted weekly limit, 1310, still ends the run after an hour). Direct AI doesn't take that path. Use a Standard key for the native loop, or put the Coding Plan key in one of the CLIs Z.ai lists, such as `claude-code` or `opencode`, and run aidd through that backend. The new `docs/reference/vendor-terms.md` summarises each vendor's published terms for the way aidd uses it. It isn't legal advice. `config.json.example`, `backends.md` and `configuration.md` show the new default.

## [3.10.7] - 2026-11-29

### Fixed

- On Linux, the panel's data-movement trace, which you turn on in Settings, now keeps a request's route. Until now, every API request, response and error in `X-AIDD-Data-Trace` showed only the route's last segment, because the trace judged what was a file path by the host's own separator, which is `/` on Linux. A request's route is now kept whole, with secrets scrubbed, and never shaped as a file path, so a route segment such as `.aidd` no longer cuts it short either. Other targets are shaped the same on every host: a path inside `.aidd/` keeps its `.aidd/` part, a URL keeps its pathname, and any other path with a separator keeps only its file name. On Windows, a path with forward slashes and no drive letter, which the trace showed whole, now shows only its file name too.

### Known issues

These are accepted for this release, which covers everything since 3.7.0:

- Still open from 3.6.0: the native agent's tools can run executable code that reaches outside the bash workspace boundary, and the sandbox build that would close it stays shelved.
- None of the 40 audits that apply to aidd was rerun for this release, so their reports describe older code.
- `@hono/node-server` (GHSA-rmxm-3fg6-px4f) and `qs` (GHSA-6pq8-jhm2-2vcw) still report moderate advisories through `@modelcontextprotocol/sdk`. aidd's MCP server uses only the SDK's stdio transport, so neither is reached by its imports. `minimatch` (GHSA-g3hv-75wg-m249) is in the lint toolchain only and not in what runs. `bun run audit:dependencies` still ignores exactly these three IDs.
- The panel's design hasn't been reviewed since 2 November, although its screens changed until 28 November. A full review of the released panel follows this release.
- The agent CLI backends are covered by test fixtures only: none of them ran live on this build.
- Still open from 3.7.0, and not only at phone sizes: a crawl of a project's Features tab intermittently times out waiting for its filter check. In the runs for the 3.10.6 candidate it failed at two of five phone sizes in one of two phone runs, and it also timed out at desktop size. The cause isn't known yet.

## [3.10.6] - 2026-11-29

### Fixed

- A project's own `.aidd/aidd.config.json` no longer chooses the provider or provider endpoints for a run launched from the panel. Panel launches read that file without the filter a CLI launch applies, so a repository's `providers` and `defaultProvider` replaced the operator's for panel runs only. Panel launches now drop the same operator-only keys a CLI launch does, as `docs/reference/configuration.md` describes.

## [3.10.5] - 2026-11-29

### Changed

- `document-changes` now stamps `shippedVersion` only on records a merge first delivers. A record that already has one keeps it when a later merge revises it, and its revision note names the later release. Before, every revision re-stamped it with the newest version, although `shippedVersion` is meant to record the release that first delivered the feature, and that is how aidd places a completed record in the milestone it shipped in. The patch-milestone reference follows. `docs/reference/feature-fields.md` describes the field that way, and says `document-changes` stamps it at each shipped merge rather than `cut-release`.

## [3.10.4] - 2026-11-29

### Fixed

- `THIRD-PARTY-NOTICES.md` now gives the Web Interface Guidelines audit's complete upstream MIT notice, "Copyright (c) 2025 Vercel Labs" included. The shared Vercel Labs licence block is built from the holder's name alone, so every release since 3.0.0 gave the line without its year. The audit's registry entry now carries the upstream LICENSE in full, and a test checks the dated line in both the registry and the committed notices. The v3.0.0 to v3.7.0 release notes carry the same notice as an addendum.

## [3.10.3] - 2026-11-29

### Changed

- aidd's history guard no longer writes hooks or Git config in a repository whose local `core.hooksPath` is already set to smokestack's `scripts/smokestack/hooks`. When aidd added or ingested such a project, the guard rewrote `core.hooksPath` and added any hook or guard script that was missing. If the `pre-push` hook itself was missing, it also copied its guard scripts over the repository's own. Those files are smokestack's delivered copies, so a missing one is now left for smokestack's delivery check to report. `docs/reference/what-aidd-modifies.md` lists it among the cases where aidd installs no hooks.
- The QC_PIPELINE, SECRET_HANDLING_RETENTION, SPERNAKIT and LICENSING audits now name the hook and license-core paths smokestack delivers: hooks under `scripts/smokestack/hooks/`, and the license core at `scripts/smokestack/check-license-core.ts` and `scripts/smokestack/lib/license-core/`. Each keeps the old `.githooks/` and `scripts/` paths for a repository from before smokestack 0.6.0. Until now they named only the old layout, which aidd and the Spernakit template no longer have. SPERNAKIT's pre-commit check also says the hook refuses a commit that stages `.aidd` additions or changes, and runs a repository's own `.githooks/pre-commit` when one exists.

## [3.10.2] - 2026-11-28

### Changed

- The in-app guides describe the panel as it behaves. Bucket is one of the ten profile facets, inferred with the others until a profile is saved and then edited directly. The dashboard's Active Runs stat and card both include queued runs. The Spernakit checkout is hidden from Projects by default, which Projects and the FAQ now say, with the setting that shows it. The listener address is set under Network Access, not Control Panel Runtime. A Triumvirate overseer can abort before anything executes.
- `--help` now says `--simulation` stops provider calls only on the `native`, `ollama`, `lmstudio` and `openai` backends; an external CLI backend still runs a real, billable session. `docs/reference/auto-rebuild.md` says the same.
- The README no longer lists `bun run smoke:backends` among the quality gates without a warning. It runs one real, billable iteration on every external agent CLI on `PATH`, its four native-family rows are simulated, and a failed row only warns unless `--require-external` is passed. `docs/reference/backends.md` and `docs/architecture/compatibility.md` say so too.
- The README says audits need Git and a committed `HEAD` unless `--audit-live-tree` is passed.
- `docs/architecture/releasing.md` records that `main` takes the single maintainer's direct pushes by design, protected only against deletion and non-fast-forward pushes, so the release gate is the successful CI run on the tag and a tag is never pushed while `main` is red. Its checklist adds `bun run audit:dependencies`, which only CI runs.
- Reference and architecture pages were corrected against the code: when an audit finding is selectable, which prompts carry the project-context digest, the per-run stop file and two other `.aidd/` paths the artifact catalog missed, the CONTEXT.md glossary, which `pipeline_status` frames exist and which queries poll, which project the report dialog preselects, which files `check:licenses` enumerates, where Grok's token counts come from, and the three ways a project is created from a template.
- `check:shared-core` is described as what it is in aidd: a check of this tree against its own `smokestack.lock`, never of other repositories. It still always runs, because it also reads smokestack's tag history when that checkout sits beside this one.

## [3.10.1] - 2026-11-28

### Changed

- `bun run advisory:audit` and `bun run advisory:sweep` now write into `D:\infra\advisories` by default: the audit's report, history, runs and weekly summary go there instead of `D:\applications\.advisory-audit`, and the sweep appends its daily row to `D:\infra\advisories\daily-sweeps.md` instead of `D:\infra\advisory-sweeps.md`. Both records now sit in git with the infrastructure they describe. `--out` and `--sweeps-file` still choose another place.

## [3.10.0] - 2026-11-28

### Fixed

- An agent on the same machine can no longer discard your uncommitted changes or open an operator terminal through the panel. The panel trusts any caller on the machine itself, and with no web token configured it trusts everyone, so a plain request to the local panel could reach both: discarding replaced uncommitted edits, and the terminal opened a shell holding the credentials the agent's own shell has removed. Discarding changes and every terminal action now need the panel's web token from every caller, the machine itself included, and a missing or wrong token is refused before anything is touched. Without a token configured, the terminal is switched off and Discard is refused, and the terminal pane and Discard's error say how to set one. The rest of the panel works as before.

## [3.9.43] - 2026-11-28

### Added

- A new guide, **Manage an application with aidd**, under Guides in the panel's docs, takes one app from a blueprint through a milestone, a release candidate, checking what users received, and the next fix. Getting started, the docs README, the quickstart, the project lifecycle reference and the recipe reference link to it. The recipe reference also says when to use `ship-changes` and `deploy`, and what `deploy` does: it runs the Deployment audit, polls an optional health URL, and attempts a local deploy tag, and it can carry on past an audit or tag failure, so check each step's result. Both pages say that `deploy` doesn't check HEAD is the commit you approved, so the project's release procedure or deploy command has to, and that a changed HEAD needs fresh approval.

## [3.9.42] - 2026-11-28

### Fixed

- The test-scenario guard reads catalogues that number their scenarios as headings (`## 3. Title`), such as farwake's and g5's. It read each section's numbered steps as the scenarios, and since the steps restart at 1 in every section, most of those catalogues' scenarios went unchecked. Each scenario is now its whole section, steps and any deeper headings such as `### Acceptance` included, up to the next heading at its level. A `#` comment inside a fenced code block no longer ends a scenario, and a fence closes only on a marker of the same kind at least as long, so a three-backtick example inside a four-backtick fence stays inside it.
- A "Corrected or retired scenarios:" item that wraps onto a second line now counts. When "because" ended the first line and the source was on the next, the item was ignored, so a correctly documented change could have been undone.

## [3.9.41] - 2026-11-28

### Fixed

- An artifact refresh no longer drops a project's existing test scenarios. `refresh-project-artifacts` rewrote `.aidd/testing-scenarios.md` from scratch, and the rewrite lost named flags, values, exit codes and acceptance checks the old list held. It now adds scenarios for uncovered capabilities and keeps the rest. Where the current source contradicts part of a scenario, only that part is corrected, and the run's changelog entry lists each correction. `testing-scenarios --mode refresh`, run directly, still rewrites the list, but must carry each old scenario's commands, values and acceptance checks into the new one, or report each it retires with the reason.
- aidd now enforces that, instead of only asking for it. After each iteration it compares `.aidd/testing-scenarios.md` with the copy it took before the agent started. A scenario is a numbered item, or a table row named by its first cell, and each is compared with its own earlier text. If one's number or name is gone, or its text changed in any way other than rewrapping, and the run's `.aidd/CHANGELOG.md` entry doesn't list it, with what changed and the source reason, under a "Corrected or retired scenarios:" line, aidd puts the earlier list back. It keeps the changed one under `.aidd/reports/artifact-refresh/` first, so nothing is lost, and the run summary names each scenario that caused the restore. A catalogue aidd can't read scenarios from, or fails to read, is reported as not checked rather than passed.

## [3.9.40] - 2026-11-28

### Fixed

- **View log** on a failed project init now works when the panel asks for an access token. It opened the log's address in a new tab, which sends no token, so a panel reached over the LAN or through a reverse proxy answered 401 while Retry and Dismiss beside it worked. The log now opens in a window on the Projects page, fetched with the stored token in a request header, never in the address. That window shows the log exactly as written, including text that looks like markup, says when the log is empty or no longer exists, and asks again each time it opens. The log itself also arrived wrapped in quotes with its line breaks escaped, because the server sent it as JSON; it is now sent as plain text.

## [3.9.39] - 2026-11-28

### Fixed

- The two logs a panel restart writes, `logs/backend-restart.log` and `logs/backend-restart.error.log`, now have the same limits as the backend's own logs. They had no size, count or age limit, because neither of aidd's log rotations knew about them. The running backend now checks them every 30 seconds with its other logs: one at the 10 MiB threshold is copied to an archive and emptied in place, at most five archives are kept, and archives older than 30 days are removed. `start:web` leaves them alone, because the restart that wrote them may still have them open. After a restart that fails, they stay as they are until the next backend runs.

## [3.9.38] - 2026-11-28

### Fixed

- Secrets are now removed from more of what aidd keeps or shows. A pipeline shell step's output and error, which aidd stores with the run and passes to the next step, a Director cycle's directive and results, its saved context and output files, the reason a failed cycle records, Director chat messages, replies and the actions a reply lists, a session's title, whether given or made from the first message, and the output shown when an app fails to start could all keep a provider key or token as it was written. Each is now cleaned where it is produced, before it is stored, shown or sent to a model, and before any long text is cut to length, so neither a secret split across lines nor the part of one left at a cut gets through. An action's links to its run, cycle or suggestion stay as they were, and so does everything else in that text.

## [3.9.37] - 2026-11-27

### Fixed

- The panel's data trace no longer carries a secret that appears in a path. With tracing on, each request's `X-AIDD-Data-Trace` header listed the paths and URLs it touched as they were, so a provider key or bot token inside a request path, a recorded URL or a file name came back whole. Only the trace's summary values were cleaned before. Every path and URL in the trace is now cleaned too, while keeping its readable shape, such as `/api/v1/probe/[REDACTED]` or `[REDACTED].json`. A Telegram bot token is caught even though the trace keeps only the path of a URL, and so is a secret written percent-encoded, as request paths arrive; harmless encoded text such as `hello%20world` is left as it was. Tracing is off unless a request turns it on.

## [3.9.36] - 2026-11-27

### Fixed

- Saving settings on Linux or macOS now makes an existing `~/.aidd` folder and `config.json` readable only by you before it writes your provider keys and tokens into them. aidd already created them that way, but a folder or file that existed before, from an older version or made by hand, kept whatever access it had, such as readable by everyone. If aidd can't narrow the access, the save stops and the file is left as it was. Windows is unchanged.

## [3.9.35] - 2026-11-27

### Fixed

- The native agent's shell tool now refuses a command that prints the environment wherever the shell would run it, not only as the first word. `command env`, `time env`, `builtin set`, `command export -p`, `{ env; }`, and an `env` inside a `while` loop or after `then` were allowed. They could print the tool's whole environment, including the home directory variables the tool otherwise keeps out of reach. That environment is built without provider keys or aidd credentials, which the tool's own tests check. A targeted lookup such as `printenv PATH` and a command started through `env`, such as `env NODE_ENV=test bun test`, are still allowed. `command -v env`, which only prints where `env` is, is now refused too. The check reads the command's text, so it can't stop a program the tool starts from reading its own environment; the stripped environment is what keeps credentials out.

## [3.9.34] - 2026-11-27

### Fixed

- Stopping an app from the panel now waits for the app's own exit to be recorded before it reports the app stopped. The stop used to return as soon as it had signalled the app. The app's exit was recorded afterwards, so that later write could replace the stop's "stopped" with "crashed", judged from the exit code alone, or, in the test suite, reach a database the test had already closed, which failed the full test run 2 times in 7. The stop now waits up to 10 s. If the exit still isn't recorded by then, it writes nothing, says so ("Stop failed: The app's exit handling did not finish within 10 s…"), and leaves the app's status as it was; stopping it again waits again. Starting an app again likewise waits for its previous run's exit to be recorded, so that late write can't land on the new run's status. Apps aidd didn't start in this session, such as one adopted at boot, stop as before.

## [3.9.33] - 2026-11-27

### Fixed

- `check:credential-disclosure` now reads a `bun -e` script the way Bun runs it, as a module. In a plain script, `await (Bun.file(p)).text()` is a call to a function named `await`, so the gate missed the read inside it: `await (Bun.file(join(homedir(), ".aidd", "config.json"))).text()` and the same read through `as BunFile`, or through a name bound to that path, were unlabelled. They now take the same label as `await Bun.file(p).text()`. A config inspection written `JSON.parse(await (Bun.file(CONFIG).text()))` is excused exactly like the form without parentheses, and nothing else is. A `node -e` script is still read as the plain script Node runs, so its results don't change. Over the 906 retained run artifacts, the gate reports nothing new.

## [3.9.32] - 2026-11-27

### Fixed

- `check:credential-disclosure` now sees through TypeScript syntax that leaves a value unchanged when it reads a credential path. `readFileSync(p!, "utf8")`, `readFileSync(p as string, "utf8")` and `readFileSync(join(homedir(), ".aidd", "config.json") as string, "utf8")` were unlabelled, so a script that read a credential this way passed the gate whatever it printed. A path wrapped in `!`, `as`, `satisfies` or `<T>`, in any nesting, is now read as the path it wraps: around the read's argument, around `Bun.file(...)` or the text it returns, inside a `join` argument, and in a value bound to a name. A config inspection is excused exactly as before, whether its path, its read or its `JSON.parse` is wrapped or not. Over the 921 retained run artifacts, the gate reports nothing new.

## [3.9.31] - 2026-11-26

### Fixed

- `check:credential-disclosure` now follows a credential path that is assigned to a variable before the read. `const p = join(homedir(), ".aidd", "config.json"); readFileSync(p, "utf8")` is labelled the same as the `join` written in the read call. The gate takes a variable's value only when straight-line code makes it certain. Where it can't be sure, because the variable is set in a branch, inside a function or with `||=`, `??=` or `&&=`, comes from a parameter or an import, or the script uses `eval`, it labels the read "unresolved credential path" if any value it can see is a credential path. Such a read is never excused as a config inspection. A config inspection that names the config path once, in a variable, is excused as before when it prints only structure. Over the 912 retained run artifacts, the gate reports nothing new.

## [3.9.30] - 2026-11-26

### Fixed

- `check:credential-disclosure` now catches a credential read whose path is built with `join`. `readFileSync(join(homedir(), ".aidd", "config.json"), "utf8")` reads the aidd user config, but no `.aidd/config.json` appears in the command text, so the gate didn't flag it whatever it printed. A `join` written in the read call, with `path.join` or `require("path").join` on either path style, is now matched against the same credential paths, and a config inspection built that way can still be excused when it prints only structure. A path assigned to a variable before the read isn't followed yet. Over the 895 retained run artifacts, the gate reports nothing new.

## [3.9.29] - 2026-11-26

### Fixed

- A pipeline no longer retries a step whose run stopped because it needs a person. A directive run can now end with `"needsPerson":true` in its incomplete result, for an owner decision or work only a person can do. It is recorded as a failed run stopped `blocked_needs_user_input`, and its step fails at once, with no retry and no auto-fix, then stops or continues the session as its `onFailure` setting says. Before, the step was dispatched again with nothing changed: on 2026-11-23 a Director pick's retry spent six more minutes and stopped on the same decision. Every other failure is retried as before, including an incomplete run without the flag. A run that ends by asking you a question, which completes with exit 0, still leaves its step completed.

## [3.9.28] - 2026-11-26

### Fixed

- A scheduled task with no project, and a Director cycle that falls back to a CLI run, now each work in a Git repository of their own, so their Git work can no longer reach aidd's checkout. 3.9.27 put the scheduler's directory under aidd's data directory, which in a source checkout is inside aidd's repository, so a run there used that repository: on its first morning the log review tried to commit to aidd's main branch (stopped only by a failing commit hook), and both scheduled runs were marked failed when aidd checked its own working tree. The directory is now made its own repository and checked on every launch, with `.aidd/` kept out of Git there as everywhere; a directory that resolves to another repository, or where Git cannot run, is refused rather than used.
- The working directory 3.9.27 gave scheduled tasks with no project, `data/scheduled-no-project/`, is ignored by Git like the Director's `data/director/` beside it. Its first run left every file it wrote there as untracked in a source checkout whose data directory is the repository's own `data/`.

## [3.9.27] - 2026-11-22

### Fixed

- Scheduled tasks with no project run again. They launched from the applications root, which a launch refuses as a bare root unless the root holds a `.aidd` folder of its own, so once the stray `D:\applications\.aidd` was removed the daily news digest and the log review failed at dispatch with "is a configured project root, not a project". A task with no project now works in aidd's own directory, `<web data dir>/scheduled-no-project`, separate from the Director's `data/director` and never at the root, so it no longer scaffolds a `.aidd` folder there. That directory comes only from the configured data directory and works however `web.allowedRoots` is set. Only the scheduler can send a launch there: the run, the recipe or skill session, each of its steps and auto-fixes, and its shell steps and hooks get that directory because the scheduled occurrence they belong to recorded no project, never because a request named the directory. The directory is refused if a link or junction at its path leads out of the data directory. Every other launch, and every shell step's other working directory, is checked against the allowed roots as before. A task's saved recipe parameters are checked against the same directory it launches in. An auto-fix inside such a session counts with its occurrence, as its steps do; auto-fixes in occurrences with a project stay outside them, as before.

## [3.9.26] - 2026-11-22

### Fixed

- `check:credential-disclosure` no longer flags a config inspection that printed only structure. A single `bun -e` or `node -e` that parses `~/.aidd/config.json` and prints `JSON.stringify` of key names, a boolean setting or the web port is excused when the whole output fits what the script projected. A printed string value, a record id, a path, a second print or a chained command still counts as a read.
- `check:credential-disclosure` now catches a read that returned one short secret. A result counted as returned content only when it was longer than 40 characters, so `cat .env` printing a single short `API_TOKEN=…` line scanned clean.
- On a phone, the New Project panel's "Create needs" line now reads from the left under the wrapped buttons; it stays right-aligned on wider screens. 3.9.25 had aligned it right at every width, which two frontend checks then failed on main.

## [3.9.25] - 2026-11-22

### Fixed

- The New Project panel now says why Create is disabled. A spec file path outside every configured application root disabled it with no message, so it looked broken, and so did an empty name, no root, empty spec text, an empty spec path, no template or an incomplete GitHub section. A line under the button now says what Create needs, and the Spec path field shows "Use the full path to a file inside an application root:" followed by the roots, or says that no root is configured, and marks the field invalid. aidd still only reads a spec file from inside an application root.

## [3.9.24] - 2026-11-21

### Fixed

- `check:credential-disclosure` now judges the command a wrapper runs, not the wrapper. Before, a shell started behind `sudo`, `doas`, `env`, `nohup`, `timeout`, `time`, `exec`, `command`, `nice`, `stdbuf`, `ionice` or `chroot` had its `-c` script ignored, so an encoded credential path inside that script went unflagged. Chains of wrappers are followed too. Each wrapper's own options, env's assignments and timeout's duration are skipped, and `env -S` is read as the command line it runs. The gate also stops treating a wrapper's arguments as files read: a wrapped `echo` of a credential path is text, as plain `echo` is, while a wrapped `cat` of it is still a read. `command -v`, `doas -C` and `ionice -p` run no command. `xargs` and `su -c` aren't looked through yet. Over the 932 retained run logs, the gate still reports nothing new.

## [3.9.23] - 2026-11-21

### Fixed

- The "audit (all)" recipe now runs every audit that applies, instead of stopping after three. Its "Run all audits" step set its own limit of three iterations, which overrode yours. aidd runs one audit per iteration, so on repose it stopped after two of 26 audits even though the configured limit was 45. The step now uses your configured limit, which is unlimited unless you set one. "audit and remediate" runs "audit (all)" as one of its steps, so it's fixed too. A test now fails if any recipe's audit step limits its iterations below the number of audits it runs.

## [3.9.22] - 2026-11-21

### Fixed

- `check:credential-disclosure` now reads bash's `$'...'` quoting in every command the way bash decodes it. A path spelled with an escape, such as `cat ~/$'.aidd/\143onfig.json'` or `bash -c $'cat ~/\x2eaidd/config.json'`, opens the user config, but the gate read the escape text as written and flagged nothing. It decoded `$'...'` only inside a PowerShell here-string. A decoded quote keeps bash's own quote boundaries, so `echo $'it\'s; cat ~/.aidd/config.json'` is now correctly just text, and a read after a script that holds an escaped quote is still judged. An escape bash keeps as written stays as written, an octal escape above `\377` wraps to one byte as bash's does, and `$"..."` reads as ordinary double quotes. A script run by `bash -c` or `sh -c` is now read the way that inner shell reads it, even when the outer shell's single quotes protected its `$`. So `bash -c 'echo $(cat ~/.aidd/config.json)'` and an ANSI-C path inside such a script are flagged too. Over the 931 retained run logs the gate still reports nothing new.

## [3.9.21] - 2026-11-21

### Changed

- An app aidd launched comes back after aidd restarts. Before, a team restart left every launched app down: aidd found its process gone, marked it crashed and started nothing, and deeper stayed down after two restarts. Now aidd starts such an app again on boot, through the launcher's normal start, one attempt each and 30 seconds apart. That covers an app whose process vanished, and a Spernakit app that has only some of its processes still running (the survivors are stopped first). An app you stopped stays stopped, and so does a Spernakit app stopped cleanly with its own stop script. An app still running is left alone. One that fails to start is logged once, shown as crashed and not retried. If you stop or start an app while it waits its turn, your action wins. There is no new setting.

## [3.9.20] - 2026-11-21

### Fixed

- `check:credential-disclosure` now flags a credential read inside a PowerShell `@"` here-string's `$(...)` subexpression however the string is used. PowerShell runs the subexpression when it builds the string, but the gate judged the body only when the string was piped on to a command other than a file writer. A body written to a file, or not used at all, kept its quotes, and those hid `$(Get-Content ~/.aidd/config.json)` inside bash single quotes. bash's `$'...'` and `$"..."` quoting is now read too; before, it hid the here-string entirely. Only what runs while the string is built is judged: literal text beside a `$(Get-Date)` stays data, and a plain body written to one literal file is still data too.

## [3.9.19] - 2026-11-20

### Changed

- The Spernakit skills take the template's regression suite and its AHEAD override expiry. `spernakit-tester` and the dance's tester step now read `tests/regression-suite.md` beside `.aidd/testing-scenarios.md`, and list `bun run test:regression-suite` among the gates. `spernakit-template-upgrade` copies the template's suite into an app that has none when the target is 3.51.3 or later, never overwrites an app's own copy, and checks the two ignore lines the suite needs. The upgrade workflow and the dance now document the `AHEAD until <version>` and `AHEAD until blob <hash>` marker. They run the target's override check from an older app, and settle an expired or free-text AHEAD entry instead of extending it.

## [3.9.18] - 2026-11-20

### Changed

- `document-changes` follows the new fleet versioning rule. A milestone's first merge that changes shipped behaviour now takes `X.Y.0` instead of `X.Y.1`, and a new app starts at `0.1.0`. A milestone already numbered the old way keeps its numbering. A rare patch milestone such as `v1.2.1` holds its merges under Unreleased and stamps exactly that version when its last feature lands. The skill also reports a merge that shows a feature wasn't split into one merge per feature, and it says that push and tag happen only inside a release Yes.

## [3.9.17] - 2026-11-20

### Changed

- A milestone named Deferred is retired, since records now have a deferred status for scope set aside. `--check-features` warns on one, in any letter case, and says what to do instead: give each of its records the milestone it belongs in, with status deferred for set-aside work, then delete the milestone. Milestone names are now MVP, vX.X or vX.X.X. It is a warning only, and nothing the coding gate selects changes.

## [3.9.16] - 2026-11-20

### Fixed

- The ASSERTIONS audit's finding template now asks for a description the report parser accepts: the invariant text followed by a `Verified:` line citing what was read or searched. Before, a report that followed the template had its findings rejected. The DATABASE, SCHEMA_CONSTRAINTS and UI_PARITY definitions had the same evidence-free example and now show the `Verified:` line too.

## [3.9.15] - 2026-11-20

### Fixed

- `check:credential-disclosure` no longer lets a PowerShell here-string hide a credential read when its terminator is piped into something other than a proved writer. A body piped to `Tee-Object`, `ForEach-Object`, `Invoke-Expression`, `iex` or `Out-String` is now judged line by line, so `Get-Content .env` piped to `Tee-Object notes.txt` is labelled as a dotenv read. Before, the here-string's quotes hid the body from the command splitter. Here-strings written by a proved writer to one bare data file stay treated as inert data.

## [3.9.14] - 2026-11-19

### Fixed

- Error text that was meant to be red now is. The Notes tab's over-limit messages and a scheduled task occurrence's dispatch error used a `text-destructive` class that produced no colour, because the theme defines no destructive colour. They now use the shared red tone in light and dark. A skipped occurrence's reason stays muted.

## [3.9.13] - 2026-11-19

### Fixed

- `check:credential-disclosure` no longer lets a PowerShell here-string hide a credential read when the same script can run the file it writes. A here-string is now treated as written data only when three things hold: nothing comes before it but the `pwsh` or `powershell` launcher, its flags and `-Command`; its writer statement (`Out-File`, `Set-Content`, `Add-Content`, `>` or `>>`) is matched in full and writes one bare file name with a data extension (`.txt`, `.md`, `.json`, `.csv` or `.log`, never `package.json`); and nothing follows the writer. Every other here-string is judged line by line. That includes a file in a directory, a variable or expression as the destination, a script, profile, hook, rc file or package manifest, any command before the here-string, and any command after the writer. There is no list of runners to keep up to date: anything not proved inert stays visible.

## [3.9.12] - 2026-11-19

### Fixed

- An audit report whose recorded baseline commit no longer exists in the project's git history now reads stale, with the new reason `baseline_missing`, however recent it is. Freshness counts code changes from that commit to HEAD. When a history rewrite had removed the commit, the count failed and the report fell back to an age-only check, so a recent report read fresh: `--audit-all` skipped it and the panel showed it as current. All 25 of repose's affected reports read fresh after its history rewrite. The commit itself is now checked once HEAD resolves. A project that isn't a git repository, or a repository with no commits yet, still gets the age-only check.

## [3.9.11] - 2026-11-18

### Fixed

- The `document-changes` skill now says exactly which README line is the project's current-version line: one in the form "This is version X.Y.Z", or the project's own name beside its current version. A line giving another version, such as a required Bun version, is never stamped. With no such line the README is left alone, and with more than one the skill stops and asks which.

## [3.9.10] - 2026-11-18

### Changed

- When the `document-changes` skill stamps a new version, it now also updates a line in the project's root README that states the current version, such as "This is version X.Y.Z", where the README has one, commits it with them, and checks that it matches the manifest, `VERSION` and the changelog heading. On a branch already stamped, it corrects only that line where it still names another version. smokestack's README had kept "This is version 0.10.2" through seven later versions because the step named only the manifest, `VERSION` and the changelog.

### Fixed

- The news digest's advisory list now names npm advisories that were updated in its window, not only those first published there. An older advisory later widened to cover more versions was never named, so the lockfile sweep that reads the digest's package names couldn't find it. The query now filters on GitHub's `modified` date, which covers both.

## [3.9.9] - 2026-11-17

### Fixed

- A validate run's summary, which is the line the run table and the team room show, now counts the warnings `--check-features` found instead of reading as clean. A project whose records are all valid but whose roadmap still has problems used to end "feature validation passed" or "validate found no feature contract issues". It now ends, for example, "feature validation passed with 2 roadmap problem(s): 2 feature file(s) valid; check-features lists each". Roadmap problems are placed-ahead records, roadmap entries for records that no longer exist and badly named milestones, and they're counted apart from other warnings. Warnings still don't fail validation, so the exit code is unchanged.

## [3.9.8] - 2026-11-17

### Added

- `--check-features` warns, and the Milestones tab's Roadmap problems box lists in amber, a completed record placed later than it can have shipped in. That's one with no `shippedVersion` sitting in a milestone above the app's own version (summon at 1.1.1 had completed records in v1.2 and v1.7), or one whose `shippedVersion` belongs to an earlier milestone than the one it sits in. Each line says where that record belongs. It is a warning only and changes nothing the coding gate selects. MVP, Deferred and other unversioned milestones, unfinished records, and apps that declare no version are never judged, and nor is an unstamped record in the milestone currently being worked on, which runs ahead of the app's version until its first behaviour-changing merge.

### Changed

- The panel and `--check-features` read an app's version the same way: `package.json`'s own `version`, or for an app without one, the version its own manifest declares (Cargo.toml, pyproject.toml, a PowerShell module manifest or Gradle).

## [3.9.7] - 2026-11-17

### Changed

- `bun run smoke:qc:fast`, and so the pre-commit hook, now runs the function-size ratchet second, after the line-limit check, so a change that adds a function over complexity 7 or over 40 lines beyond the committed baseline fails before it's committed. Until now the ratchet ran only in the full `smoke:qc`, and 3.9.4 merged over it after passing the fast gate, both reviews and the full test. It replays from the step cache while none of the files it measures has changed, so a warm run adds nothing.

### Fixed

- A full `bun run smoke:qc` no longer fails `build:analyze` with "its inputs changed while it ran" when nothing was edited. The step rebuilds `frontend/dist`, which it also checks, and every build writes a fresh timestamp into `dist/release-build.json` and `dist/index.html`, so the step always looked as though its inputs had moved under it. That check now leaves out the `dist` the step writes itself, and still fails the step if a source it builds from changes during the run. Its cached pass still covers `dist` as the build left it.

## [3.9.6] - 2026-11-17

### Fixed

- A pipeline step whose run was killed by stopping its session now reads Stopped, like the session above it, instead of Failed in red with "Run finished with status killed". A real error the run left is still shown, and a write-boundary violation still fails the step. A run killed for any other reason, such as during recovery after a restart, still fails its step. Steps recorded before this change that failed only because of a stop read Stopped as well, on the Runs page and on the session report.

### Changed

- A stopped session in which a step failed on its own now reads "Stopped with failures" (amber) instead of plain Stopped. That shows in the session's row on the Runs page, in the Live Console's pipeline summary, and on the session report. The session is still stored, filtered and counted as stopped. The Dashboard doesn't show session status, so it's unchanged.

## [3.9.5] - 2026-11-17

### Security

- A direnv `.envrc` file is now treated as a credential store, like `.env`, since it usually holds lines such as `export TOKEN=...`. Reading, editing and searching refuse it without showing its contents, a bash command that names it as an argument is refused, and the disclosure scanner flags a command that read it. As with `.env`, a bash command that finds files for itself, such as `grep -r`, can still read one. Only the exact name counts, so a checked-in `.envrc.example` or `.envrc.sample` stays readable.

### Fixed

- Starting a run no longer waits forever on a repository with a slow or hung `core.fsmonitor` program. The check that records which aidd revision a run came from now gives each git command ten seconds, output included, then stops waiting, stops git and the processes it started that can still be found, and records the working tree's state as unknown. It also no longer starts git in a way that, on Windows, could leave the control panel's port held after aidd stops.

## [3.9.4] - 2026-11-17

### Changed

- On the Projects page, an idle sync is now a plain grey badge instead of a green one, so the Sync column stays quiet and an error stands out. A maturity stage that is under way is teal instead of amber, which is left for real warnings such as an old spec: in the maturity rings on the Projects page and the Dashboard, and in the ring, stage icons and stage badges on a project's Overview. Progress bars on the Projects table and the Milestones tab now show a visible track at 0%, as the Interview tab's bar already did.
- On a project's Features tab, the priority most rows share is shown plain, so only the rows that differ carry a colour. Before, one P1 among twelve P2s left twelve amber chips down the page. A P1 keeps its red unless every row is P1.
- In the History timeline, a run title now reads as one sentence: "Directive run was blocked" instead of "Directive run Blocked". A run you stopped now carries a "stopped" badge under "was stopped", instead of a "stop requested" badge that read as if the stop were still pending. The Dashboard's recent activity reads the same way.
- On the Runs page, the History footer counts "runs", as the filter bar does, instead of "items". While more history can still load, the filter bar's total carries the same "+" as the footer.
- On the Scheduled page, a daily or once-a-year cron schedule now shows a plain reading, such as "Every year on 29 March at 04:15.", above the raw expression. Before, the reading appeared only on hover, and only for hourly schedules. The schedule editor and the Director cadence read these schedules the same way.
- The permission toggles in Settings (Director chat file edits, scheduled Director auto-launch and local network access) are amber only while they are switched on, so you can see at a glance which of them is enabled. The same goes for a scheduled task's "I understand … unattended" acknowledgment, which turns amber once ticked.
- The audit definition and project-rules editors on the Audits page now use most of the window's height instead of a fixed 320 or 260 pixels, and the audit file's path wraps after a slash rather than in the middle of a folder name.
- In a menu that ends with a destructive action, such as Delete on a recipe, a divider now separates it from the routine actions above.
- In the Report a bug and Report a feature dialog and the milestone and commit message dialogs, the description field now lines up with the full-width fields beside it. The report and Directive dialogs no longer show the "describe the issue" error on the first click elsewhere; it appears only after you try to submit.
- On the Docs pages, the On this page outline now always marks one section, including an article short enough to fit without scrolling.
- An artifact row whose label only repeats its path or its file name, such as questions.md or docs/, shows that name in the monospace face used for paths. A project's cost with no reported runs reads "Unknown" in muted text, so it steps back from real figures. The skill import dialog's example path starts with "e.g.", so the empty field no longer looks filled. In the Badge Lab, the specimens go to four columns only once the widest one fits. When a run's CLI, model and reasoning badge is squeezed, the reasoning part now drops its gauge icon before its text is cut. Where the part still has room for a letter, it shows the start of the value and an ellipsis instead of the icon beside a sliver of one letter; squeezed narrower than that, it shows no text, as before.

### Fixed

- Screen readers now read a segmented option's count apart from its label, as "Features (12)" instead of "Features12". The launch target chip on a project's overview is read as "Launch target: Native, glm-5.3, high" instead of "Nativeglm-5.3high", and a maturity stage's header gets the same pauses between its parts.

## [3.9.3] - 2026-11-17

### Security

- The agent's glob tool now stays inside the project. A pattern that could reach outside it (one starting with a drive letter or a slash, or with a `..` step, including one inside braces such as `{..,src}`) is refused before anything is searched. A link or junction inside the project that leads out is no longer followed, so nothing beyond it is listed, and the result says how many such links were left out, not how many files lie beyond them. Every match is also checked against the project the way read and write paths are.

### Fixed

- The agent's grep and glob searches now stop after five minutes and say so, where before a search over a large folder with few matches could run for as long as it took. Glob now also honours a cancelled run, as grep and bash already did, and a search cancelled before it starts returns nothing. A stopped glob stops reading folders at once, rather than leaving its walk running in the background, and a glob that couldn't read a folder says so instead of reporting fewer files.

## [3.9.2] - 2026-11-16

### Changed

- In Settings, the toolbar that stays pinned while you scroll is now solid, so the form no longer shows faintly through it between the tabs and Discard. When there is nothing to save in a wide window, its "No unsaved changes on this tab." line sits beside Discard and Save Settings, so the bar is one row (59 pixels instead of 83) and covers less of the form. In a narrower window the line keeps its own row, so all five tabs stay in view. Unsaved changes and a blocked save always get their own line under the buttons.

## [3.9.1] - 2026-11-16

### Added

- A `purpose-gap-review` skill compares what an application is meant to do with what users can actually do: missing planned capabilities, incomplete workflows, operational gaps and stale specifications, with requirements kept apart from suggestions and non-goals. It only reads, and reports in the conversation unless asked to save it.
- `aidd leases [project]` lists the feature leases held against a project, with each holder's run, process and whether it may still be alive. It only reads.

### Changed

- A button that switches something on now looks on while it is on, not only while the pointer that clicked it is still over it. On the Projects page, an open Import Existing or New Project carries a teal outline and tint, the same selection the tab lists use, and so do the console's Pretty, Raw and Wrap and a secret field's reveal. Before, the only sign was the hover colour left by the click, which disappeared when the pointer moved. Segmented controls keep their own raised tile, and an unavailable segment stays a bare label.
- The `document-changes` skill now stamps a version at each merge to main that changes shipped behaviour, following the aidd milestone the merge delivers: `X.Y.0` is the unwritten base of milestone `vX.Y`, so the first such merge is `X.Y.1` and each later one takes the next patch, and a fix to an earlier milestone's feature continues the current version. A merge of docs, tests or records stays under Unreleased, a branch is stamped once however many times the skill runs, and a version that doesn't fit its milestone is reported instead of forced. It still never tags or pushes.
- On the Scheduled page, the new or edited task form now stops at the page's bounded width instead of running the full screen around a much narrower set of fields. The unattended-changes confirmation now sits directly under the toggle that asks for it, rather than under Launch target. That toggle now explains what it allows for every kind of task, not only recipes, and Launch target says what happens when it is left unset. A paused task's Next line now reads "Not scheduled while paused" instead of a live countdown beside its Paused badge.
- On the Profile Matrix, the header stops at the same width as the Summary table, so the mode toggle, freshness and Refresh sit at the table's edge rather than far to its right; Edit mode keeps its full-width table, and the toggle no longer has anywhere to move. When editing a recipe, its description, name and policy badges each appear once above the fold instead of three times: the Description field is the copy to edit, and the badges stay on the Steps card. Its Reload is now a bordered button rather than a borderless one that read as another badge, and a parameter's description grows to show all of its text instead of being cut off mid-sentence. The launch card on a recipe's page is now as wide as the Parameters card below it, so its close button sits beside the form instead of across the screen.
- On the Projects page, New Project stays teal at rest but steps down from the filled teal plate while its intake is open, so the form's own Create is the one teal action rather than the button that would close the form. In the intake, the Template select and the GitHub repository field now sit in the same grid as Name, Root and Description and share Name's width, instead of the Template select spanning the whole card above a half-width form.
- On the Runs page, the Kind and Status columns are narrower, so run and pipeline names get more room before they are cut off, notably with a run open in the console beside the tables. A project name no longer breaks mid-word, and the tables no longer scroll sideways to reach their Actions column at 1920 with a run open. A run's title stays on one line with its command control beside it, instead of wrapping and leaving the control alone on a middle line, and a cut-off name shows in full on hover. The Model column, step rows included, shows the CLI, model and reasoning on one compact line instead of two stacked boxes; the full identity is still in its tooltip. When the tables are narrower, with a run open beside them or in a 1440-wide window, the project and kind move onto each row's date line and their columns give their width to the name.
- In the docs, glossary and other term lists give the term column only the width its longest term needs (at most 10rem) instead of a fixed 12rem, so definitions get the space back and short ones no longer wrap to three or four lines. Every term in a list still lines up in one column.
- On the Director page, the Suggestions filters now carry "Type" and "Risk" labels, and the line beside them names what it counts ("Showing 10 of 22 suggestions") with a Reset button once a filter is on. The header badge now says how many have launched as well as how many are open ("20 open · 2 launched"), so the two numbers no longer look like they disagree. A suggestion's title now gets two lines, and the feature id it targets is shown in full beside its rank instead of being cut off at the end of the title. When you open a suggestion, Preview, Launch and Dismiss come straight after the suggestion and its reasoning, before the evidence, which is now a short list of labelled values with the raw JSON behind a "Raw evidence" toggle.
- In Director Chat's list of chats, each row now shows its time once, as the date below the title. A chat with no message yet is titled "New chat" instead of "New chat · 06:48 AM" above "Nov 2, 2026, 6:48 AM". When several have no message yet, they are numbered "New chat 1", "New chat 2" from the oldest, in the list and in the delete confirmation. Once you send a message, the chat is titled from it as before.
- In the Launch directive dialog, the Launch directive button is now the dialog's teal primary from the moment it opens, instead of a greyed-out button under a heavier Cancel. Clicking it before choosing a project or writing a directive now shows "Select a project before launching." or "Enter a directive before launching." under the field, as Ctrl+Enter already did. It is unavailable only while a launch is in progress, and Ctrl+Enter can no longer start a second launch during that time.
- On the Diary page, the header, filter bar and day cards now end on one edge instead of the Schedule diary button sitting several hundred pixels past the feed on wide screens. The two filters carry visible "Event kind" and "Time window" captions, so their two selected "All" segments are no longer told apart only by screen readers. Today and Yesterday no longer show a misleading age ("Today · 6h ago" above a run from 25 minutes ago); older days keep theirs. A diary entry is now a row of its day's card, beside that day's activity: kind, phase, project, title with a one-line summary, and Read entry, instead of a mostly empty panel of its own. The project Diary tab keeps the same bounded width, so each activity's time stays near its title.
- In the badge lab's Constrained widths card, every specimen now has the same two-line caption: the budget and the rendered width on one line ("179px · 158px"), with Fits or Clipped below it. The four compact badges in a row now line up instead of sitting under two to four wrapped lines. Screen readers still hear "179px budget, renders at 158px".
- On the Telemetry page, the filter toolbar now counts every invocation in the window (for example "Showing 76 of 76") instead of the 50 rows the Recent invocations table loads, and narrows only when you pick an outcome. Cost by project shows every priced project and the three busiest unpriced ones, with the rest behind "Show N more projects", and a project with no reported cost shows a muted dash instead of a bold "Unknown".
- In Settings → Run Engine, the Budgets & Timeouts card now gives Idle timeout and Idle nudge timeout the same width as every other field, and says that token and cost limits are cumulative and only warn directly under Max tokens and Max cost. In the CLI table, "Local override" now appears only under an idle timeout that differs from the shared value; an inherited cell shows the shared value in its placeholder instead of a caption under every row.
- On the Recipes page, the table's Actions column now stays pinned to the right edge when the table is wider than the window, so Launch and Details are always in view and the other columns scroll beneath them. Before, at 1440 pixels wide, both buttons sat behind a horizontal scroll.
- In Settings → Workspace, each Shared Files entry now shows its Source and Target paths one above the other at the card's full width, instead of two narrow boxes side by side with little room for a path longer than d:\applications\AGENTS.md.
- In the Import skill dialog, Category now sits under Local folder, above Preview, so the steps read in order: choose the folder and category, preview, then import. Before, Preview came between the two, and picking a category after previewing cleared the preview and left Import disabled.
- On the Projects page, the table's column chooser now reads "Optional columns 0/8" instead of "Columns 0/8", so its count no longer suggests that no columns are showing.
- On a project's Dependencies tab, the lines between features are easier to see at rest, fade further when you select a feature, and have their own entry in the legend. In a wide graph, the most-connected features in a column now sit next to the features that depend on them, so their lines no longer run under unrelated cards.
- On a phone, a project's Diary tab now puts Write today's entry (or Update today's entry) at the left of its row instead of alone at the right edge; on wider screens it stays on the right.
- On a project's Artifacts tab, an artifact you can open now shows the word View beside its name, where before only a small eye icon hinted that clicking the row opens the viewer.
- On a project's Management tab, the rename, move, re-run intake and delete cards are now sized to their forms and laid out two to a row on wide screens, instead of growing wider than their forms in three columns and leaving Delete project alone on a row of its own.
- On a project's Artifacts tab, the maturity groups always read in stage order (Specified, Structured, Mapped and on), even when one of them is open, and each artifact row's size, age and Mark N/A action now sit at the row's right edge instead of partway across it.
- On a project's Runs tab, the Local runs table's Started column now fits a full date and time on one line instead of pushing AM or PM onto a line of its own; the Result column gives up the space, and Summary gains a little width.
- On a project's Reports tab with no reports yet, File report is now a framed button with its label, on a phone too, instead of borderless text that looked like the sidebar's Report link and showed no change on hover.
- Editing a feature's spec and notes: Save is now the highlighted action, and Cancel and Save sit in a footer pinned to the bottom of the dialog, Cancel first, so they stay on screen however long the spec is. The Description and Spec text now wraps at the same width as the edit boxes below it.
- In a feature's details, a long unbroken command, path or URL in the Description or Spec card now wraps inside the card instead of running past its border into the Metadata column.
- On a project's Diary tab, Write today's entry (or Update today's entry) has its own row above the filters, on the right, instead of sitting in the middle of the filter bar between the time window and the "Showing" count. The filter bar now holds only the filters, the count and Reset. The button stays in view on a phone and when the diary is empty.
- On a project's Interview tab, each question's open arrow now leads the row, before its priority badge, as it does once the question is open. It no longer sits alone at the far right edge of a wide screen, more than a thousand pixels past the question, and it no longer jumps sides when you open a question.
- On a project's Milestones tab, the Auto-place features button explains itself: hover it or tab to it and its tooltip says what auto-place repairs. The small question-mark icon beside it, a 16px target with no button outline, is gone, so the button and New milestone sit at the same spacing as the rest of the row.
- A project's Features tab shows more of its table. The "approved audit findings ready to work" count and its Work approved findings button now sit in the table's "Feature runs use" strip instead of a card of their own, so the table starts higher, and the tab's intro fits on one line. When filters hide the table, the findings card stays and now ends where the toolbar and table end instead of running to the page edge.
- A project's Audits tab is calmer and lines up with the rest of the page. Its header, status strip and tab strip stay on the full page width like every other tab, so the header's actions no longer float far past the inventory and the tab strip no longer scrolls Overview and Profile out of view. An audit the project deliberately leaves off now reads "Not run" instead of a red "Missing", and the small Info icon under each audit name is gone: the definition path is in the row's Details instead.
- The Dashboard previews open on what needs attention. Project Health lists the lowest priority scores first, Feature Status shows the highest-priority rows of the fleet (then by project), and Feature Summary puts the applications with the most pending work first; the sortable headers still give the alphabetical view in one click. In the three full-width cards, the "Showing N of M" readout now ends where its table or list ends instead of at the far edge of the card. When Project Health is stretched across both columns, its rows run two across, so the card is three rows deep with no empty right third.
- The Audits tabs are clearer about what they show. On Applicability, a column that stands for several equivalent assurance buckets says so, with "· N buckets" beside its range and every bucket listed in a tooltip that keyboard focus opens. On Catalog, Launch targets is a labelled row like the controls it gates, its badge counts projects ("N of M projects selected"), the audit that opens in the editor on load is no longer tinted until you pick a row, and the row you pick keeps the sidebar's active tone and teal edge, so it stays marked when you scroll back up from the editor below the table. On Overrides, the inherited effect has its own column, switching off an audit the profile requires is marked "Overrides required" in red, and the desktop list's scroll area ends on a whole row instead of cutting one in half.
- Spernakit has no release path of its own any more: the template and its derived apps release with `release-readiness` and `cut-release`, like every other repository. The `spernakit-bump` skill, its `spernakit bump` recipe and the `spernakit release` recipe are retired. The template's test, bug-to-feature and remediation steps stay as the new `spernakit test and remediate` recipe.
- The Dance only upgrades apps. It takes a released template version (or the release marked Latest), confirms the tag is published and green in CI, syncs, tests, remediates and verifies each app, and commits each upgrade. It no longer ships the template or stamps and tags apps; each app's release is its own `cut-release`. The `spernakit dance` recipe takes `templateVersion` instead of `bumpHint`, and the checkpoint records `templateVersion` and `D3_committed` (schema version 2).
- Feature validation now refuses the `assignedTo` field. Every record belongs to its app's lead, so a record names no owner of its own, and a record that still carries the field is reported until the field is removed. The field is gone from the feature-fields reference and its full sample.
- Took smokestack v0.6.6 (a shared-core delivery), v0.6.7, v0.7.0 and v0.7.1. The pre-commit leak guard now refuses a commit when it can't read what is staged, and it also reads files git calls binary, such as UTF-16 text and files marked `-diff`. The pre-push screenshot guard accepts a states contract, at least three interaction states of one page, as well as the routes contract. The pre-push history guard asks for the `.aidd` ignore rule only in a repository that has a `.aidd`, so aidd's own check is unchanged. Every delivered file's header names smokestack as its owner. The delivered shared-core sync can retire a group a repository no longer takes, reads a never-delivered copy one release behind as behind rather than drift, and holds one lock while it changes its record of deliveries. Its delivered `departed.ts` no longer exports the two functions only smokestack itself calls, so aidd's dead-code check passes again. v0.7.2 and v0.7.3 then split the leak guard's setup into its own script and made the self-test's case 19 remove the working-tree copy of its staged file, so the guard's patch step is tested on every git; the self-test's scratch repositories read no global or system git configuration, and a failed check prints the last guard run's output.
- The `spernakit-template-upgrade` skill keeps executable modes. A Windows copy keeps a file's bytes and drops its executable bit, so the upgrade now lists every executable path in the target tag, sets the bit only on files it owns and touches, leaves files in the app's `smokestack.lock` to smokestack's own delivery, and checks the index against the tag and the lock before it commits.
- Updated tooling and frontend dependencies to the approved November fleet targets (root: eslint-plugin-jsdoc 65.4.5, knip 6.45.1, typescript-eslint 8.72.2; frontend: `@tanstack/react-query` 5.107.1, lucide-react 1.72.0, zustand 5.1.0, `@tailwindcss/vite` 4.3.5, tailwindcss 4.3.5, vite 8.3.8 and others). TypeScript stays on 6.0.3, and the third-party licence and notice files are regenerated for the shipped packages.
- Updated dependencies to the versions Phillip approved on 11-14 (#49699): prettier 3.10.1, eslint 10.15.0, eslint-plugin-jsdoc 65.4.6, puppeteer 25.17.0, elysia 1.4.32 (root and backend) and lucide-react 1.73.0 (frontend). TypeScript stays on 6.0.3. A new project's scaffold pins the same eslint, prettier and typescript-eslint versions as the root.
- Editing the global applicability mapping on the Audits page now keeps its controls together.
  While the editor is open, the toolbar's Edit Global Mapping button is hidden, and the editor's
  own header holds Cancel and Save Mapping. The JSON box spans the card and is shorter, so the
  legend and the first rows of the matrix stay in view below it.
- On the Skills page, a skill's id now takes its own line instead of being cut short. Below the 80rem split, the Run directive row stays in view as a sticky row, and the keyboard and screen readers still reach it in page order.
- In Settings, each provider's row now sits inside the Providers card, under the line that says to expand one to edit it, instead of as five separate cards below it.
- On a project's Audits tab, the table ends on a whole row instead of cutting the last one off. An expanded row no longer leaves a sliver of the row above it under the sticky header.
- In the docs, a document that isn't in the rail now shows a "Current document" row and an "Open {title}" link back to its page, so one document is always marked as current.
- In the Recipes catalog, each recipe's Launch is now a secondary button beside Details. Before, it was a dimmed primary until a project was chosen, then a teal plate on every card.
- A primary button that can't be used yet, such as Save Settings before any change, now keeps its teal plate, dimmed like every other button. Before, it turned grey and read weaker than the Cancel beside it.
- In a feature's details, backtick-quoted text in the Description, Spec and Notes now shows as code, the Spec's steps are split into a list, and Notes share the same reading width, with long tokens kept inside their row.
- In the docs, a plain glossary term now reads at full strength, like a code term, instead of a muted grey dimmer than its own definition.
- An app that can't be launched because it has no start script now says "No start script" on its launch control, with the full reason on hover and for screen readers.
- aidd now installs a project's Git hooks into `scripts/smokestack/hooks/`, smokestack's layout, instead of `.githooks/`. A repository still on the old layout is left alone, including a fresh clone of one and one that still tracks hooks under `.githooks/`.
- Milestones named `vX.Y.Z` are version bounds as well, so a record shipped in 1.1.1 places under `v1.1.1` instead of being pulled back to `v1.1`. A record already in a valid milestone stays there. Milestone placement no longer fills in a missing `shippedVersion`: the release that delivers a record stamps it.
- The `spernakit-dance` skill names the leak guard at `scripts/smokestack/hooks/`, and the old `.githooks/` path for apps not yet upgraded. The `document-changes` skill asks for an `[Unreleased]` section only in a changelog with version headings.

### Security

- The lockfile now resolves hono 4.13.16 and `@hono/node-server` 1.19.18, which `bun audit` no longer flags (five moderate advisories and one low: GHSA-jpvv-r467-5p4w, GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v and GHSA-3gg2-335m-rxc6). Both arrive only through the MCP SDK, and aidd uses only its stdio transport, so no aidd HTTP path ran the affected code. `bun run audit:dependencies` passes again.
- The built-in agent's bash tool refuses Windows PowerShell (`powershell.exe`), including behind a variable, `start` or `cygstart`, its ISE host and a backslash path. It refuses window launchers (`start`, `cygstart`, `conhost`, `wt`, `explorer`, `rundll32`, `runas`) outright, rather than judging what they would start. The terminal's shell picker no longer offers Windows PowerShell; PowerShell 7 is `pwsh`.

### Fixed

- A project whose package.json gives no version now shows the one its own manifest declares, instead of "Not declared": a Cargo package or workspace version (such as repose's `[workspace.package]`), pyproject's `[project]` or Poetry version, a PowerShell module manifest's `ModuleVersion`, or Gradle's `versionName`. Nothing is run to find it, a version computed at build time still reads as not declared, and a manifest that won't parse is skipped.
- Feature validation no longer passes a record that will not load. A `feature.json` that fails to
  parse or breaks the feature contract, such as a `blockingContext` set to `null`, used to drop out
  of `--check-features`, validate runs and the run gates as if it had been deleted, leaving only a
  "no longer exists" roadmap warning. It now counts as an invalid record, with its load error
  named.
- Leaving a project's Notes tab with unsaved text now asks first. Changing tab, opening another
  project or page, or closing the browser shows "Discard unsaved notes?": Cancel keeps the draft,
  and Discard changes leaves. Text typed while a save is still running is no longer replaced by
  the saved copy when the save finishes. If refreshing the notes fails, the editor and the draft
  stay, with a short notice, instead of an error page.
- Project Detail no longer shows "Loading project" for good when its first request fails. It
  shows the failure with a Retry button and a link back to Projects; a missing project still says
  "Project not found".
- A feature that was finished but never committed, usually because the gate was red, no longer waits for approval forever. Once a later coding run ends green with a feature it completed and a commit in the run, every record parked that way goes back to backlog, with a note naming the run and why it had been parked. Records parked for another reason (a verification the agent couldn't run, a question for a person) keep waiting as before. One limit remains: a completion that needed no commit, during a run in which another session committed, still counts, because a run can't yet tell its own commits from another session's.
- A failed database read while the scheduled-task runtime re-arms its timer no longer stops automatic scheduling. The re-arm falls back to a database-independent 15-second retry floor with the failure logged, a rejected fire-and-forget tick arms its own retry timer, and only one timer is ever installed; dispose cancels it. Claims are untouched: recovery never redispatches an occurrence that was already claimed or dispatched.
- An audit run that inspected a fixed checkout no longer stamps its report with whatever the canonical store's HEAD has become by persistence time. The run captures the execution checkout's HEAD once at startup and carries it separately from the canonical report destination, so the report's freshness pin names the revision the audit actually inspected and a later legitimate main movement does not change it; freshness ranges now start at the inspected revision instead of skipping over churn the audit never saw. A replay from a dead run's log and non-git checkouts keep their previous fallbacks.
- An audit no longer takes credit for a feature another writer completed while it ran. Audit finalization observed canonical feature completions without the read-only exclusion, so an unrelated root feature could enter the iteration's completed list, reach completion stamping (dating a record the concurrent writer left undated) and parking, and feed the run's completion counts and AI summary as if the audit had done the work. The audit's own findings, ledger events and reports persist as usual.
- A recovered Director auto-launch dispatch no longer starts from a blank slate. The suggestion rows are the cycle's durable progress, so a dispatch that takes over a stale claim inherits the quota its predecessor spent and the projects it holds — even after that work has finished — keeps an operator's own launch out of the automatic accounting, and finalizes a record that accumulates the earlier launches instead of erasing them. A reservation abandoned by a crash (`launching` with no outcome) counts against the ceiling and is never re-dispatched.
- The interview now matches each answer file to the question it records, not to the number in its file name. An answer file written for an older questionnaire, which numbered categories rather than questions, used to be linked to the wrong question, and the questions it actually answered were asked again or skipped. A file that answers several questions now marks each one answered, a new answer never overwrites an older file, and a file that answers none of today's questions is kept and listed under "Unmatched answers" in `responses.md`. Answer files now record their question as the questionnaire's own priority bullet, so the web panel reads answers the CLI wrote. The panel's index links the file that really holds each answer.
- On Windows, a `git.cmd`, `claude.cmd` or similar file committed to a project no longer runs in place of the real program when aidd works in that project. Windows used to look in the working directory before PATH. aidd now turns that off for itself at startup (`NoDefaultCurrentDirectoryInExePath`), and finds git, pwsh, bash, taskkill and every backend CLI by full path, from PATH's absolute entries only. A backend CLI that isn't on PATH is reported as missing instead of being started by bare name, and a configured backend command must be a name or an absolute path.
- Starting the web panel no longer leaves an untracked `data/aidd-panel.db.writer` in the checkout. The writer lock moved to that file this release and `.gitignore` still named only the old `.db.lock`.
- Git and the other helper programs aidd starts (process listing, process termination, shell detection and the installed-CLI status probes) no longer receive the panel's own `AIDD_WEB_AUTH_TOKEN` or `AIDD_TELEGRAM_BOT_TOKEN`. They used to inherit the whole environment, so a project's commit hook run through aidd could read the panel token. Everything else in the environment still reaches them, so git signing, ssh agents and proxies work as before.
- Performance, build-output and Lighthouse audits run in an isolated worktree now measure the real production panel. The worktree's install ran with NODE_ENV=development, and the panel build that follows the install inherited it, so Vite emitted React's development build: about 40% more JavaScript on the critical path and false red gates. The postinstall build now always runs as production (without aidd's own credentials), `check:critical-path` names a development React build outright instead of reporting it as over budget, and `release-build.json` records the mode the bundle was actually built in rather than always saying production.
- A Director auto-launch decision that was mid-way when the panel restarted is now finished without waiting for another restart. A decision claimed moments before a restart was still marked as in progress when the panel came back, so the startup pass skipped it, and nothing looked at it again until a later restart happened to come at least ten minutes after the claim; meanwhile newer cycles could retire its suggestions. The panel now checks again when that claim goes stale, and keeps doing so while it runs.
- A Director cycle that fails while the database is briefly busy no longer blocks every later cycle. Recording the failure was a single write: if it hit a busy database, the cycle stayed "running" for good and the Director refused to start another. The write is now retried, and if it still can't be stored the error names the cycle rather than passing silently.
- A stop or time limit that lands just before an agent starts now stops it. When the run's deadline had already passed, or an operator stop arrived, before aidd began reading the agent's output, the abort was missed: the agent ran anyway and its success was accepted. aidd now checks for an abort before starting the agent, starts nothing, and reports the original reason (the time limit or the operator's stop).
- Launching the execute-audit skill from the panel no longer runs the audit inside a second aidd run. The skill is written for a session outside aidd and starts aidd's own audit command, so as a panel skill run it became one run waiting, for hours and at a real token cost, on another run that did the audit outside the panel's queue and linked to nothing. Skills that only drive an audit (execute-audit, hygiene, watermark-audit) now declare it, and launching one starts that audit run directly, still credited to the skill. An agent run started from inside an aidd agent's own session is now refused with a message saying where to launch it instead; metadata checks such as `--check-features` still work there.
- Kill no longer signals an unrelated process that has been given a dead run's old process id. When a run had no heartbeat file, Stop and Kill trusted the pid stored on its row, and the system may have handed that pid to some other program since. The row now records the process's start identity beside its pid (database migration 0016, applied at the panel's next start), and a row pid is signalled only when that identity matches the live process. A different process is left alone and the run is recorded as ended; when the identity can't be established, the run is left a stop request instead.
- Two panel backends starting against one database can no longer both take its writer lock. The lock was a file a backend owned by having created it, and a dead holder's file was deleted to take it over, so two backends that both found the holder dead could each delete the other's new file and both carry on as the writer. The backend now holds an operating-system lock on `data/aidd-panel.db.writer` for its whole life, which the system drops when the process ends, however it ends; nothing is deleted to take it over. `data/aidd-panel.db.lock` is now only a record of the holder: a left-over one never blocks a start, and a backend removes only its own record.
- Two runs can no longer write to one checkout at the same time when one of them was started from the command line. A command-line run takes no slot under the panel's run limits and has no row in the panel until it ends, so the panel could start a writer beside it, and a second command-line run on another feature could too. Every run that may edit the project now takes a lease on its checkout before it writes anything, setup included, kept beside the checkout's git folder (or in `.aidd/checkout-lease` without git). It holds the lease for its whole run, except a coding run in its own worktree, which gives it up once that worktree is ready and takes it again from merge-back to the end of the run (evidence, merge, run summary and log cleaning); if another writer keeps it for ten minutes, the merge is withheld and the worktree kept, as with a metadata conflict. A second writer waits up to a minute and then stops with the holder's run id, and the panel keeps a queued writer waiting until the lease is free. Read-only runs are unaffected, and a crashed holder's lease is cleared once its process is gone. Where aidd can't prove the folder is on a local disk, including every macOS volume, the lease can't be held, so a run that would edit the project stops and says why.
- A queued run that edits the project in place now waits while a pipeline session is active in the same project, unless the run belongs to that session. Queued runs were admitted by counting other runs only, so an unrelated coding run could start beside a running pipeline and both wrote to the same checkout. Runs in their own worktree, and runs in other projects, are not held back.
- `smoke:qc` and `smoke:qc:fast` no longer cache a pass for files that changed while the check ran. The cache recorded a pass against the files as they stood when the step finished, so an edit made mid-run was treated as checked, and the next run skipped it. Each step's inputs are now noted before it runs and compared afterwards; if any changed, were added or were removed, the step fails with an "inputs changed" message and nothing is cached.
- A pipeline shell step or hook now finishes only when nothing it started is still running. A command that started a detached background process and exited was marked done straight away, so a metadata-only step passed its write check while that process could still write outside `.aidd/` afterwards. On Windows and Linux the command now runs inside a container set up before it starts (a job object, or a child subreaper), so any process still running once it exits is stopped and noted in the step output, and the step fails if aidd can't confirm they're gone. On other platforms a metadata-only shell step is refused, since no container is available there.
- The built-in agent's check against destructive git commands now reads the refspecs after `--`. `git push -- origin +main` (a forced update) and `git push -- origin :main` (a branch deletion) got through because the check stopped reading at `--`, while the same pushes without it were refused.
- A metadata-only pipeline step, or a run with a write allowlist, can no longer write outside the repository through a link inside an allowed folder. The guard allowed anything spelled under `.aidd/`, and git doesn't follow links, so a junction at `.aidd/link` pointing elsewhere let a write change an outside file while the guard saw only an allowed path. A step or run now refuses to start when an allowed folder is reached through a link, or holds a link that leads anywhere outside that same folder (into `.git`, elsewhere in the repository, or outside it), a link that can't be resolved, or a hard-linked file. A link like that made during the run leaves the result unverified. Links between places inside the same allowed folder still work.
- The built-in agent can no longer force-push past the repository's pre-push guard. `git push --no-verify`, a `core.hooksPath` that skips the hook, `remote.<name>.push` or `remote.<name>.mirror` settings, and an alias such as `git -c alias.x='push --force --no-verify origin main' x` all got through and rewrote the remote. These are now refused, `git config` may not write those settings, and an alias the command defines is judged as what it expands to. An external CLI running with its permission checks bypassed can still skip the hook; only the remote's own protection closes that, as docs/reference/what-aidd-modifies.md now says.
- The built-in agent can no longer run a destructive git command by putting it in a variable first. `x='git reset --hard'; $x`, a subcommand hidden in the value after `git -C` or `git -c`, and a `clean.requireForce=false` setting assembled from pieces all got past the check that refuses commands which discard uncommitted work. The check now also reads each command with the variables it sets replaced by their values, the way bash runs it. Ordinary uses such as `g=git; $g status` still work.
- The frontend size gates (check:critical-path and verify-minification) now fail when their budget file is missing or incomplete. A missing budget used to be skipped and reported as passing, and an empty or partial one held no limit at all, so both gates could report green without checking any size. Each budget must now state every limit as a positive whole number, and only `--update-budget` writes one.
- The built-in agent's file tools no longer hand a project's credential files to the AI provider. They only checked that a file was inside the project, so read_file, the search tool and a plain `cat .env` in bash all returned a `.env` or `.npmrc` to the model. Reading, editing and searching now refuse a recognized credential file without showing its contents, including one reached through a link, a wildcard or another Windows spelling of its name, and a bash command that names one as an argument is refused. A bash command that finds files for itself, such as `grep -r`, `find -exec` or a script, can still read one: bounding what a running program opens is a separate, open problem. Templates such as `.env.example` stay readable, and the agent can still create or replace a credential file with write_file.
- A project path must now stay inside your allowed folders where it actually leads, not just as spelled. A symlink or junction inside an allowed folder could point anywhere, and a project id naming one opened that project's records from outside the folder. Such a path is now refused. Ordinary projects, links that stay inside the folder, and an allowed folder that is itself a link work as before.
- A misbehaving AI provider can no longer use up memory by streaming without end. The streaming reader counted only the text, reasoning and tool arguments it kept, so a line that never finished, frames it ignored, or very long tool names and ids could grow without limit. Every byte now counts toward a 256 MiB ceiling, one unfinished line is capped at 8 Mi characters, a turn may open at most 1,024 tool calls, and tool names and ids count toward the existing text limit. A stream that passes any of these is stopped with a short error.
- A run's result now comes only from what the model said. With Claude Code, text in a user or system message, such as an echoed prompt, was read as the model's answer, so a result marker that was only quoted back could be taken as a finished result. Every CLI backend also took printed output it couldn't parse as the model's answer. Now only an assistant message or a successful result counts. Unparsed output still appears in the run log, but it is never read as a result.
- Director Chat no longer acts on a reply the model didn't finish. A reply cut off at the length limit or withheld by the provider's content filter was shown as complete, and any tool calls in it ran, so a truncated reply could start a Director cycle. Such a reply now fails the turn without running anything, and any actions earlier in the same turn are still listed with the reason.
- A run with a write allowlist no longer fails because someone else changed a file during it. In the live project tree, any change outside the allowlist counted as the run's own, so an edit or commit you made by hand while a run was going stopped it with exit 76. Now a change that none of the run's tool calls wrote, edited or named is left as it is, listed in the run summary as not made by the run, and doesn't fail it. A file the agent wrote or named outside the allowlist still fails the run, and so does a file lost while the agent ran a destructive git command such as `git checkout -- .`, since those name no file. The retry prompt no longer claims that changes were reverted in the live tree, and it tells the agent never to revert, restore or check out a change it didn't make.
- A Director cycle run through a CLI now reads the whole fleet summary. The summary had grown to about 590 KB, and the agent was told to read it in one go, so it saw only the first 15 or so ranked items and reported on the fleet as if it had seen them all. The agent now reads numbered pages of about 16 KB, small enough for every supported CLI to show whole, and its output must return each page's token in order. aidd checks those tokens, and each completed cycle records whether its agent read every page, part of them, or (for Direct AI) was sent the whole summary inline. A cycle that read only part shows a "Partial input" note in Recent Cycles and above the suggestion list. The pages leave out only data repeated elsewhere, and list a project's stale or missing artifacts in a short form. Today's summary is 16 pages, 247 KB.
- An agent can no longer reach outside its workspace through a link that points at a file that doesn't exist yet, or through a glob. Writing to such a link with `write_file` or `echo x > link` used to create the file wherever the link pointed, because the containment check skipped any path that didn't exist. A glob such as `cat lin*/x` was checked as the literal text `lin*`, which never exists, so a link it matched went unchecked. A link to a missing file is now judged by where it points, and a glob argument is expanded inside the workspace with every match checked. A glob matching more than 1,000 paths is refused.
- An agent's bash command can no longer read or write outside its workspace through a link inside a folder it has moved into with `cd` or `pushd`. Paths after a `cd` were checked as if the command were still at the workspace root, where the link doesn't exist, so `cd sub && cat link/x` read through `sub/link` while `cat sub/link/x` was refused. A path is now also checked from every folder the command can move into, including any links and glob matches there.
- Desktop tables give their spare width to the columns whose content varies. On Runs, Model's column is wider (240px) and shows the CLI on its own line above the model, so a model and reasoning level up to about "claude-sonnet-5-5 · high" show in full instead of "claude-o… med…". Anything longer is still cut short, with the full identity in its tooltip. Name takes the remaining width, and Active and History still line up column for column. Telemetry's Recent invocations gives the space to Resource alone, and Project has a fixed width. Scheduled tasks no longer give their flexible space to text that is the same on every row, and a project's Features table no longer lets its Added and Completed dates take width from the columns that vary.
- Sortable column headers keep a 24px click target at desktop widths, the WCAG 2.2 minimum. Before, the button was only as tall as its 16px label. Phones keep their 44px target.
- A run that hits zai's exhausted weekly limit (HTTP 429, code 1310) no longer retries silently until its deadline. It still retries every five minutes, since some weekly limits come back early, but after an hour of nothing else it ends as rate-limited. Its summary names the limit and the reset zai states, read as UTC+8. The native backend then rests for an hour, whichever provider a native launch would use, so new launches move to another backend or say why they can't run. A triumvirate run ends the same way but rests nothing, because it doesn't record which role's backend was limited.
- Two coding runs can no longer end up working on the same feature. Clearing a dead run's feature lease could race another run taking it, and leave two runs holding one feature. Each run now writes its own lease claim and holds the feature only if no other claim there may still be alive. A claim is removed only once its own process is certainly gone, so a run the panel wrongly thinks dead keeps its leases. Leases now live in a folder per feature under the git common directory (`aidd-feature-leases/<feature>/`). The old single files are no longer read, so this version was switched over with every aidd process stopped. Leases are refused on a volume aidd can't prove local, including every macOS volume, and that run says why.
- The panel no longer fails a run that is still alive. A permission-denied process check (an elevated run seen from an unelevated panel) now counts as alive, not dead. A run with no heartbeat whose process may still be running, or whose pid isn't known yet, is left running past its startup window instead of being failed and having its worktree removed. The panel shows it as "No heartbeat since start" instead of "Starting…" forever, so a person can stop it. As a result, a run whose pid was taken by another process stays listed until someone stops it.
- The advisory audit report names every stale hold it counts, in a new "Stale holds" section. Each one gets its owner, date, age and reason, and says whether its finding is still reported, no longer reported, or in a tree that wasn't swept. Before, a hold appeared only beside a finding it matched. A stale hold whose finding had gone was counted in the header and named nowhere, so the weekly advisory run had nothing to copy and stopped.
- When the feature validator fails, the feature review sweep's report now names the failing records on its Detail line. Before, it printed the validator's "Issues:" heading and nothing after it, so the reader had to rerun the validator to find out what failed. Warnings stay out of the Detail line, since they don't fail the check.
- An agent's bash command can no longer reach outside its workspace through a path attached to a short option, such as `tar -C../outside`, `sort -o/etc/x` or `grep -f../outside/x`. Those paths were never checked, because a token starting with `-` was treated as a plain flag. The attached value is now judged like any other argument, including whether it's a link that leads out of the workspace (`-Cescape_link`). Which letter takes the value can't be told from the command, so the value is judged at every split: `tar -xC/etc`, `-xC../x` and a clustered link name such as `-xCescape_link` are refused, and so are the attached forms `sort -osrc/out.txt` and `gcc -Isrc/include`. The separated forms `sort -o src/out.txt` and `gcc -I src/include` work as before, and the refusal says to use them. A bare `/` attached to an option is refused too, as it already was when given separately, so `awk -F/` and `cut -d/` are refused; `awk -F'[/]'` still works.
- A provider's rest mark, which aidd writes to `data/provider-rest/` when a rate limit names its reset, no longer shows up as an untracked file in a source checkout.
- The release version checks (`check:version-parity` and `check:fresh-release`) now read the newest version below a leading `[Unreleased]` section instead of failing on it, and refuse an `[Unreleased]` heading anywhere else.
- `smoke:qc` now rebuilds the panel when anything the Vite config imports changes, not only the config file itself.

## [3.8.0] - Internal build, unshipped

### Added

- `consolidate-features` can trim a feature record's notes once their history passes 3,000 characters. It first archives the exact original under `.aidd/reports/consolidation/`, then replaces the notes with one current-state entry that cites the archive by path and hash. Its helper refuses any trim that changes another field, drops the citation or doesn't shorten the notes. `document-changes` runs the trim on the records it touched before each commit it prepares, and feature validation warns about records whose notes are due one.
- Feature validation warns when more than two features are in progress at once. It is a warning, not a limit: coding runs rank every in-progress feature ahead of the backlog, by priority, so each one opened delays the backlog further.

### Changed

- A completed feature keeps the milestone it shipped in. Adding, deleting, reordering, renaming or reassigning milestones no longer moves it to a later milestone because it depends on later work. The milestone checks accept that dependency when one of the feature's own notes is dated and names it, and keep reporting it otherwise. `feature-coverage-audit` files a backfilled record of shipped work in the milestone it shipped in.
- aidd's product overview and audience guides moved to [beazley.org/projects/aidd](https://beazley.org/projects/aidd/). The GitHub Pages site and its workflow are removed, so `site/` is no longer a published root for the licence, media and public-copy checks.
- The artifact reference lists `.aidd/specs/` and `.aidd/evidence/` as tracked project records, and says how evidence is named.
- Dependencies moved to the versions the main apps now share, among them `@tanstack/react-query` 5.105.3, lucide-react 1.67.0, Tailwind CSS 4.3.4, `@vitejs/plugin-react` 6.2.1, eslint-plugin-jsdoc 65.4.3 and globals 17.14.0.

### Fixed

- `check:licenses` passes again. The notes-trim helper shipped without an entry in the distributed-materials registry, so the licence check had failed since it landed.
- New projects pin globals 17.14.0, the version aidd itself now uses; the scaffold had stayed at 17.13.0 when the dependencies moved.
- The full quality gate passes again: the compiled prompt snapshots carry the coding prompts' new note-retention sentence, and the milestone violation check is split back under the 40-line function-size ratchet without changing what it reports.

## [3.7.1] - Internal build, unshipped

### Security

- The native agent's bash tool now parses the command structures it supports before deciding which of its variables it can trust: lists, `&&` and `||`, pipelines, background jobs, subshells, `{ }` groups, if, while, until, for, select, case, `[[ ]]`, `(( ))` and functions. Anything else is refused with the construct named, instead of being judged by a looser scan. Each fix below closes a way a command could read or write files outside the workspace.
- A variable counts as set only after an assignment bash is sure to make in this shell. An argument shaped like an assignment (`echo a=x`), an environment prefix (`a=x true`), an assignment behind `&&` or `||`, in a branch not taken, in a subshell, pipeline or background job, and a quoted or escaped name (`"a"=x`, `a\=x`) all leave the variable unknown, and a path that uses it is denied.
- A `for` loop's variable keeps its loop value only when bash surely runs the loop here. A loop that may be skipped, runs in the background or a pipeline, or has a redirection that can fail (`done >nodir/x`, `done <nofile`, `done 3999>&1`) leaves it unknown, while `done 2>&1` still keeps it. A `select` loop's variable is never trusted, because bash sets it from the reply it reads. Loop words count only where bash reads them as keywords, so `echo for x in a do` binds nothing.
- Outside quotes a backslash keeps the next character in the word, so `echo foo\; TMP=src` is one echo command rather than an echo followed by an assignment. Quote state follows bash's escapes. Comments and heredocs are handled conservatively: every word in them is still checked, so an escaped quote, an apostrophe in a comment or heredoc, or an escaped space before `#` can no longer hide the command after it.
- `cd` with no target is judged by the words bash runs, including `"cd"`, `c\d` and `if cd; then`. Each element of a colon list such as `PATH=a:../outside` is checked on its own, and assigning `CDPATH` is denied. Expansions bash would run differently from the policy's reading are denied: `+=`, assigning `IFS`, `shopt`, `set -f`, and reusing a name a loop or function body has already read.

## [3.7.0] - 2026-11-01

### Added

- The optional `aidd` agent skill launches a named native skill against a registered project and follows its session result. Its canonical package ships in aidd; `bun run skill:install` installs it explicitly for Codex, Claude or a separate skill catalog and preserves unmanaged or locally edited destinations. The authenticated API reference client accepts explicit POST requests from UTF-8 JSON body files.
- The Director offers a consolidation task when a project still holds completed audit or remediation findings. It suggests the feature-consolidation-document-changes recipe and shows the work as "Completed findings to fold" on the dashboard. The suggestions table accepts the new task type through migration 0014, applied at the next backend startup.
- `bun run news:digest -- <command>` supplies the daily digest's advisory and release queries, feed and article readers, duplicate tracking, and validation. Queries follow every release page within the bounded page limit and give network requests a deadline. Daily files live under `news/`; the archive command moves files older than a week into `news/archive/`, preserving collisions for inspection.

### Changed

- Dependencies moved to the versions the main apps now share, including croner 11, and every direct dependency is pinned exactly. In a schedule, a `?` day with a named weekday now means that weekday, a daily 02:30 fires at 03:00 on the spring-forward night, and an hourly or finer schedule also fires through the repeated hour on the fall-back night.
- Sixteen architecture and reference pages now match current behavior. Provider keys belong in the environment and project config cannot supply providers, credentials or listener access. Metadata-only intake and `web.allowedRoots` detect or bound rather than sandbox, and shell commands keep the account's permissions and network access. The pages also cover the missing-marker completion recovery, the write allowlist in prompts, shared interview answer files, Director chat tools, the benchmark stacks, dashboard and polling sources, and uninstalling the optional agent launcher.
- Project discovery's default ignored folders now include aidd's own `.tmp-aidd-*` smoke workspaces, agent and editor folders (`.agents`, `.claude`, `.codex`, `.cursor`, `.idea`, `.kilo`, `.vscode`), `.worktrees` and `*.old` copies. A fresh install, whose default root is the folder holding the aidd checkout, no longer lists the smoke workspaces as projects. A configured `web.ignoredFolders` list still replaces the defaults.
- Skills no longer write a feature record for a one-off content, data or metadata change: `spec`, `doc2feature`, `bug2feature` and `codebase-analysis` report it to the owner, and feature review clears a finished one-off with a changelog entry.
- A new documentation standard guides the documentation skills. `document-changes` creates a missing public changelog at `docs/CHANGELOG.md`, and the update-application-documentation recipe reports missing guides and layout migrations as separate work instead of doing them.
- aidd's own hooks moved to `scripts/smokestack/hooks`, so an existing clone must run its prepare step to repoint `core.hooksPath`. The leak guard now refuses staged private key files by name, such as `.pem`, `.key`, `.p12` and `.gpg`, and the delivered hooks still run a repository's own `.githooks` hooks.
- `repo-governance-audit` treats serialtcp's fork settings and private vulnerability reporting being off on awesome-htmx as approved exceptions.
- Reviewed the 34 audits applicable to Summon and corrected 27 definitions plus the shared methodology and severity guidance. Audits now distinguish diagnostic evidence from permission to repair, use the project's actual tools and topology, keep executable probes outside the target, and grade findings by demonstrated impact.
- New projects' `.gitignore` keeps `.aidd/` out of Git wholesale. The artifact catalogue and parity checks distinguish local records from tracked product files. The history guard respects a repository that has removed its guard hooks or ignores its metadata, instead of reinstalling them.
- Consolidation carries each lasting acceptance criterion into its owning feature before removing a completed finding, records one-off changes in the changelog, and leaves explicit owner or upstream questions visible. Feature review reports unfinished one-off work for a decision instead of removing its open record.

### Fixed

- `git restore 'src\..'` and similar quoted Windows paths no longer get past the native agent's destructive-git check. Git for Windows read them as the repository root, so they could discard uncommitted work across the tree.
- Director cycles use the CLI the Director profile names. Direct AI was running them first whenever its surface was on, so choosing Codex still went to the Direct AI provider. Direct AI now runs a cycle only for a profile set to Native, so a named CLI costs a full CLI run per cycle. Director chat stays on Direct AI whenever that's on, because its tools exist only there.
- A brand-new project gets its push guard and leak guard again. Since 2026-10-24 the scaffold's `/.aidd/` ignore rule was read as the project declining them, so projects created in that window still have neither.
- `news:digest advisories` accepts `--start previous`, which starts where the last complete run ended, so daily windows leave no gaps. A failed run, or one whose window doesn't join the recorded end, leaves that mark where it was.
- A run that hits Zhipu's 5-hour limit now reads the reset date in the provider's message and waits for it, or ends as rate-limited when that falls past its time limit. It used to retry on the five-minute fallback. The weekly limit stays on that retry, because its calls have usually come back well before the date it names.
- Asking the panel's API for an audit that has no definition now answers 404 naming the audit, not a 500 whose message held the audits folder's full path. Saving a schedule that names such an audit is refused the same way.
- Feature validation now reports a `createdAt`, `updatedAt` or `completedAt` more than 10 minutes in the future, naming the field and its value. These came from agents typing a time by hand, and they misordered every age and recency reading that trusts the field.
- A coding run can now declare that a record's own spec holds it until something outside the run happens, with `AIDD_RESULT: {"featureId":"<id>","status":"parked","reason":"..."}`, instead of being recorded as exit 73. The iteration must make no commit. The run ends there and shows "Completed · work parked", because the record would otherwise be selected again.
- A run now notices when files that were already uncommitted at its start are changed, removed, staged or committed, even if they are restored byte for byte before it ends (a same-size replacement that keeps its write time goes unseen). aidd compares them after every tool call, names them in the run summary and the ledger, tells the next iteration, and shows the run as "Completed · existing work changed". A `commit-bundles`, `document-changes` or `ship-pr` run that only stages or commits such files shows "Completed · existing work committed" instead, because committing existing work is what those skills are for, though aidd cannot verify the task delegated those files. The run keeps going, and the report does not blame the agent, because in a shared working tree the change may be a teammate's.
- Claude Code runs that use subagents now report their full output tokens. aidd was taking the session's output from a field that covers only the main thread, so a run with six subagents recorded 37,050 output tokens instead of 202,713. Input could also fall short. Cost was already correct, and runs already recorded keep their old numbers.
- Documentation and commit tasks can adopt explicitly delegated existing changes after reviewing their scope. Fresh agents retain protection for unrelated and concurrent edits instead of treating every inherited change as either forbidden or automatically owned.
- The credential-disclosure gate recognizes an empty scanner report containing only counts and fixed rule names. Inline source mentioning dotenv files no longer turns that metadata into a disclosure; returned content, extra fields and nonempty findings still fail closed.
- Director suggestions name only records in the roadmap's active milestone. A finding mapped to a later milestone is still counted in project health, but it is no longer offered as a run that the roadmap gate would stop at its first step.
- Audit launches from Runs require an explicit audit selection instead of silently choosing Code Quality. Project, run mode and additional CLI arguments keep visible labels, and invalid launch arguments are rejected before a run is recorded. Supported per-run limit arguments remain available.
- Gate cache enumeration skips ignored runtime and dependency directories before entering them, so a disposable checkout disappearing during cleanup cannot break unrelated source checks. Maintained inputs and generated-build consumers keep their content keys and read errors.
- Feature consolidation checks each finding's current completion state and byte snapshot before writing or deleting it, then checks the archived source during final validation. Reopened findings and changed review notes invalidate the old fold plan; matching acceptance criteria or a stale completion timestamp cannot make them eligible.
- `--check-features` now rejects an existing malformed or unreadable roadmap and names it in the run summary. A missing roadmap remains optional, and validation leaves project metadata unchanged. The shared run checks also report the roadmap issue at run end and carry it into the next iteration's prompt.
- Default test discovery stays inside aidd's maintained `test/` tree, so an isolated audit checkout under `data/worktrees/` cannot add another project's tests to aidd's gate. The preload and nested test/spec discovery remain covered by an executable fixture and a failing unbounded control.
- The panel and CLI share numbered interview answer documents and the progress index. Saving a panel answer preserves other answers from older multi-question documents, refuses a file collision with another question's answer, and writes preserved answers before replacing the saved answer's original file.
- An allowlisted run sees its writable paths in its first prompt. Its discard check distinguishes a committed staged file from lost pre-existing unstaged content, and an unreadable baseline cannot count as confirmed absence. Every mode's instructions require agents to leave concurrent changes they did not make alone.
- Documentation-only work is no longer parked merely for reporting that no live UI check was owed. Both the selected and final feature records decide whether live verification is required; a live acceptance clause or non-documentation file still requires it.
- Final-check reporting uses the gate output's last verdict, including an explicit `exit: N` line, instead of letting a successful shell wrapper hide a failed gate.
- A review-only run that omits its result marker keeps the text after its last tool call as a separate unconfirmed report. The run still fails its result contract; an aggregate transcript is not accepted as its final report.
- Director audit and remediation suggestions include only dependency-ready work, while blocked findings remain visible in project health. Scheduled CLI runs retain their scheduled source in telemetry.
- Advisory sweeps include the BBS and application-worktree roots by default and write a package query's label once. Fleet hook checks detect repositories with a missing hook directory or a dispatcher that invokes no leak guard.
- Updated the in-range lockfile to clear the body-parser High advisory present in the earlier dependency tree, with the corresponding third-party notices refreshed.
- Isolated Bun audits install frozen development and production dependencies before starting the agent, using copied package files instead of writable cache hardlinks. Setup failures, escaping local dependencies, tracked edits and stop requests fail before provider execution; setup output is retained canonically, and uncertain child cleanup keeps the checkout for diagnosis.
- Audit benchmark scoring accepts a finding's citation to the exact source span of a cataloged function, as well as its name. The span is recorded from the original fixture before the agent runs; citations to another file or a neighboring function do not count.
- Audit agents now run in a disposable checkout of the project's committed HEAD by default, so ordinary relative writes from audit probes stay in that checkout. Explicit absolute host paths remain subject to the agent account's permissions. aidd persists accepted reports and findings into the live `.aidd/`, discards the audit checkout without merging, and records leftover tracked edits as an audit integrity violation. `--audit-live-tree` explicitly opts out with a warning; otherwise a committed Git HEAD is required.

### Known issues

- Still open from 3.6.0: an agent tool's executable code can reach outside the bash workspace boundary, while the sandbox build stays shelved. A direct loopback caller can use the panel's working-tree discard and terminal endpoints whether or not a token is configured. Git and administrative subprocesses inherit aidd's own two tokens. Orphan-worktree cleanup discards a failed run's unmerged work, as the opt-in worktree design states.
- The native agent's shell policy is a text check, not a boundary, and a command spelled to get around it can still pass. Audits on 2026-11-01 reproduced eight such spellings, accepted for this release: targetless `cd` forms that reach the home directory, variable expansion the check models differently from bash, quote handling that hides whole commands, colon-list assignments such as `CDPATH`, short options with an attached path, glob-matched and dangling symlinks, a git command held in a variable, and `--no-verify` or `core.hooksPath` getting a force push past the pre-push guard. None is new since 3.6.0, and other agent CLIs run outside this policy entirely.
- A destructive git command that needs a different reading of its backslashes per word, such as `git re\store 'src\..'`, can still pass that check. It also predates this release, and it's the same kind of spelling as those above.
- `@hono/node-server` (GHSA-rmxm-3fg6-px4f) and `qs` (GHSA-6pq8-jhm2-2vcw) report moderate advisories through `@modelcontextprotocol/sdk`. aidd's MCP server uses only the SDK's stdio transport, so neither is reached by its imports. `minimatch` (GHSA-g3hv-75wg-m249) is in the lint toolchain only and not in what runs. `bun run audit:dependencies` ignores exactly these three IDs, so CI can pass with them while any other advisory still fails it. Nothing ends that ignore on its own, so it has to be re-decided at the next release.
- Two agent CLIs ran live on builds just before this release: `claude-code` ran three audits and `codex` ran a Director cycle. The others are covered by test fixtures only.
- At phone sizes, a crawl of the Features tab intermittently finds a filtered row's controls missing. The cause isn't known yet. The same crawl passes at desktop size, and it wasn't run at tablet sizes, where only page loads were checked.
- Starting a run from the panel's own pages wasn't exercised while testing this release.
- A Director cycle's badge can show a Native profile's model instead of the model that ran. It's cosmetic: the cycle itself isn't affected.
- The design review of this release's changed screens didn't cover the Director's new consolidation suggestion, because the test data had nothing for it to suggest.
- Five GitHub code-scanning alerts from August remain open and weren't fully triaged: four in test helpers, and one about HTML comment stripping in the Markdown code, which renders without raw HTML.

## [3.6.0] - 2026-10-19

### Added

- Provider rest: a resting backend starts no new runs until its rest ends, and runs already going are never switched. Anyone can rest a backend from Settings > Run Engine > Provider Rest or `aidd rest set|clear`, and claude-code, codex and grok also rest on their own when a rate limit reports its reset time. A default or standing launch (schedules, recipe steps, the Director, audits, project creation) moves to the first free substitute and the run shows "Substituted"; a launch where a person picked the backend offers "Relaunch on <substitute>" or "Run anyway", and on the CLI `--cli` naming a resting backend exits 2 unless `--ignore-rest` is given. A direct CLI run that was moved keeps the reason in its run log, its heartbeat record, the live Runs view and its finished row.
- A fifth feature status, deferred, for scope the owner has set aside. A run never selects a deferred record, it does not hold its milestone open, and a feature that depends on one stays dependency-blocked. Only a person sets or clears it: the panel can defer a backlog or waiting-approval record and return it to backlog, refuses either while a run is active in the project, and aidd restores any record an agent moved into or out of deferred, including on a timeout exit. An audit that sees a deferred finding again does not file it as a recurrence.
- Deferred records are left out of a project's feature total, its percentage and each milestone's fraction, and are counted beside them on the roadmap card, the milestones table, the projects table and card, the project card's milestone chips and the dashboard row. A milestone holding only deferred records shows its deferred count alone instead of 0/0.
- `aidd stage --project-dir <dir> [--skill <id>]` copies a project's contract files into `.aidd` exactly as a run would, then stops: no provider, no feature claim, no history-guard install, nothing written to the project root and no blueprint placeholders seeded.
- An audit can require a surface, a web frontend or a database, so LIGHTHOUSE, FRONTEND and WEB_DESIGN_GUIDELINES no longer apply to command-line tools and DATABASE and SCHEMA_CONSTRAINTS no longer apply to projects with no database. Evidence comes from declared packages or from a file scan; a scan that hits its entry budget or an unreadable directory rules nothing out, so the audit still applies and is marked undecided. Every reader of applicability (audit selection, the catalogue, maturity scoring, Director priority and the profile preview) decides through one resolver, and an explicit per-project requirement or exclusion still wins.
- The Profile tab's Applicable audits card gives each audit one line saying why it is on or off: the reason it does not apply, the surface found and its evidence, or, in amber, that it applies only because detection could not finish.
- A review-only skill run returns its report and aidd saves it to `.aidd/reports/<skill>-<date>.md`, never replacing a file aidd did not write (it falls back to `-aidd`, then `-aidd-2` to `-aidd-5`). A review-only run that returns no report, or whose report cannot be saved, is recorded as incomplete and exits 1.
- `feature-review` takes a status scope. The default is unchanged; a wider scope checks records of work under way or done against the code and gives each one verdict (current, stale, status wrong or cannot tell), rewriting only backlog records.
- `check:function-size` joins `smoke:qc` beside the 300-line file gate. It counts functions over cyclomatic complexity 7 and over 40 lines across cli, backend, shared and frontend source and fails any change that raises either count above the committed baseline. It is the same gate Spernakit runs, measured with a syntax-only ESLint pass.
- `bun run aidd-client` and `bun run features:backfill-timestamps` are registered package scripts and documented.

### Changed

- Upgrading: migrations 0012 and 0013 run on first start. 0012 adds a column recording a run's backend substitution and 0013 adds the stopping state and stop request time for pipeline sessions; every existing row reads as no substitution and no stop requested, so no stored data changes meaning.
- The README names its author and links the beazley.org writing about aidd.
- Audit mode gives each agent session exactly one audit and works through the selection in order. An audit whose session fails or whose report is rejected twice is dropped from the run and named in its summary. A credentials, quota or launch failure of the backend as a whole never counts against an audit, and four failed sessions in a row across different audits end the run as an error, naming the backend as the likely cause. A run that gave up on some audits and finished others is a partial success.
- An audit that could not be performed still writes its report, marked so that every freshness reader passes over it: the audit stays stale and its findings are kept, and such a report never replaces a real report written the same day. Older reports whose status line says skipped are treated the same way.
- A feature's priority is its own. The run-end reconcile no longer sets every roadmap feature's priority to its milestone's number, the milestone planner no longer writes priority, and the panel's row Priority selector edits the feature's own P1 to P5 instead of acting as a second milestone picker.
- Session Stop on a pipeline session lets its runs end at their iteration boundary and shows the session as stopping until they do; while it is stopping, the button becomes Force stop, which kills the runs' process trees, including a run linked or re-attached after the force stop.
- Agents are told in every prompt never to pipe a gate, since a pipeline reports the exit code of its last command.
- Audits: CODE_QUALITY skips the 300-line rule and the missing `check:max-lines` finding when `.aidd/project.md` records an owner waiver, and quotes the waiving line; TS_STANDARDS says the TypeScript 6.0.3 hold covers every repository.
- Skills: `consolidate-features` carries every criterion of a record it folds, with its measured values, keeps a record whose criteria it cannot map, and never commits its own helper scripts; `deployment-readiness` no longer writes a placeholder deploy script, and aidd's own placeholder `deploy` script is gone; `update-roadmap` no longer promises milestone priority propagation; `devdiary-update` writes to beazley.org/devdiary, takes its watermark from a Covered through line, and formats each diary file with that repository's Prettier after checking it is not ignored.
- The feature-review sweep finds applications again by walking the folders under the applications root that carry feature records, and each report lists the records whose own files were committed to after the record was last edited. The per-application report is named `feature-review-all-<date>.md`.
- The advisory sweep and dev diary discovery cover D:\applications, D:\infra, D:\scripts and D:\amiga, dropping the retired D:\public. A sweep narrowed with `--root` names each default root it skipped, and one that read nothing still prints what it covered.
- Bun 1.4.3 is the minimum runtime. Tooling and workspace dependencies were updated (eslint 10.12, typescript-eslint 8.71, prettier 3.9.10, knip 6.41, vite 8.3.4, `@tanstack/react-query` 5.104, zod 4.6.6, pino 10.4, bun-pty 0.5.1 and others); TypeScript stays on 6.0.3. The licence table names the version each workspace declares rather than the root's.
- Took smokestack v0.3.0 through v0.5.7. Smokestack now owns the shared gate, hook and sync files and this repository declares what it takes in `smokestack.lock`; the `install:history-guard` and `install:leak-guard` scripts moved there with it. Files delivered from smokestack no longer count toward this repository's coverage figures.
- Documentation: the README page list, prerequisites, contributor gates and deployment notes were corrected; the vocabulary defines Ingest and Register as the two actions of the Ingest Existing lane; the deployment and release docs say `start:web` stops the aidd panel on its port by default and how to run a second checkout beside it; the walkthrough recording runbook moved into the reference docs; the audit applicability and provider rest pages match the code.
- Documentation checked against the code for this release: `--project-dir` is required for a project run and has no default, correcting the 3.5.0 note that it defaults to the current directory, while `--director` does not take it, and the CLI help says the same; CI runs on pushes to `main`, on `v*.*.*` tags and on pull requests to `main`, not on every push. The reference and architecture pages now describe the `deferred` status, the pipeline `stopping` state, the shared interview question grammar, one audit per session, shared files copied on every run except validation, and an Origin allowlist that applies to every panel.
- Maintenance with no change in behaviour: the leak-guard installer's printed `prepare` wiring was corrected, then superseded when the installers moved to smokestack; values used only inside their own file are no longer exported, and the test-only `DOC_GROUP_ORDER` and `NAV_DESTINATIONS` are gone; the feature-review sweep's cross-application summary under `reports/` is ignored; the scripts' coverage floors cite what the gate measured; the history-guard HookSpec note says why both hooks keep an existing install.
- Tests: the terminal test hands the shell this process's environment whole; the shared-core sync's tests sit with the sync and run the delivered copy from this repository, including against a tree that does not match; the audit name-and-chip test reads the row where it now lives; the build-revision test spawns git with `windowsHide`; the in-process shared-core helper collects `console.info`, where the sync has reported since smokestack v0.5.1; the docs cache test removes its linked directory with `removeTempTree` and names its record, smoke-cache-key-closure.

### Fixed

- The feature-review sweep accepts the deferred status. It kept its own status list and reported every deferred record as invalid; it now takes the canonical list.
- Runs and pipelines: a read-only run no longer claims commits or feature completions another session made while it ran, and its AI summary sees only its own commits; an audit-findings sweep works only the audit findings the project page counted, not ordinary backlog records; a scheduled occurrence whose run is still queued stays running instead of finalizing as failed; a scheduled run's source reads Scheduled, not Web.
- The CLI's interview mode reads `questions.md` with the panel's parser, so a wrapped question stays whole and the CLI's question count and numbering match the panel's.
- An audit catalog root with no `audits/` directory is an error instead of silently making every audit apply to every project.
- Native agent: the bash tool's `timeout_ms` is bounded before spawning; a cancelled run reaches in-flight tool subprocesses and kills their whole process tree, reporting "cleanup incomplete" when it cannot confirm the tree is gone; a timeout or abort notice is no longer cut off by long command output.
- Gates: the step cache is keyed on the Bun version; `build:analyze` is keyed on the revision, `dist` and both reports and replays a pass only over a report its check would accept; the Prettier cache is keyed on the lockfile, config and frontend stylesheets; `self-contained` scans only tracked and not-ignored files and reruns when any scanned root changes; `check:docs` is keyed on exactly the files and link targets it reads, including targets under excluded folders and its own hashing code.
- A project's existing pre-push hook and guards are kept rather than rewritten and staged on every aidd run; only a missing one is delivered.
- A hook aidd installs is executable on disk as well as in the index. The scaffold's copies are stored without the exec bit, so on Linux and macOS git skipped the new pre-commit and pre-push hooks until the next checkout.
- The release screenshot crawl reads a feature row's Source as the label the Source filter offers. It used the cell's whole text, which for a feature row is every option of its Source select, so a panel with editable features failed the capture. It also waits for the filtered table to render before looking for row controls; a single look found no table and failed the capture again.
- The shared hooks find bash by path, so a PATH that lists the WSL launcher first no longer breaks every commit.

### Security

- The leak guard fails closed when a private pattern is not a valid expression, and a refusal names each file and counts lines per pattern kind without printing the refused content. A key refusal names only the file where the rule fired.
- The run ledger, `runs.jsonl`, is scrubbed for secrets like the iteration artifacts.
- The startup public-interface self-test probes IPv6 interfaces as well as IPv4.
- The native agent's bash workspace check reads a path as bash opens it. A backslash in `.\.` no longer hides a parent directory, a backslash-newline line continuation is joined first, and on Windows `..\` counts as the parent too. `git rm --cached --no-cached` no longer slips past the destructive git check, because the last of the two options decides.
- `check:credential-disclosure` no longer reports a PowerShell here-string written to a file, or a read whose own program reported the file missing, as a disclosure. A missing-file report excuses a read only when every line of the output is accounted for, so a report planted in another file's content excuses nothing.
- Known and accepted for this release: four findings from the 2026-10-20 security audits stay open at reduced severity. A direct loopback caller can use the panel's working-tree discard and terminal endpoints whether or not a token is configured; a forwarded request, or one whose Host the panel does not trust, still needs the token. Git and administrative subprocesses inherit aidd's own two tokens. Orphan-worktree cleanup discards a failed run's unmerged work, as the opt-in worktree design states.
- Known and accepted for this release: an agent tool's executable code can still reach outside the bash workspace boundary. The finding (audit-agent-tool-sandbox) stays open while the sandbox build is shelved; the owner accepted releasing 3.6.0 with it open.

## [3.5.0] - 2026-10-08

### Added

- `bun run advisory:audit` runs `bun audit` across every owned project tree and writes one record of the estate's dependency advisories: findings with severity and range per tree, trees that could not be audited, lockfiles skipped by name, trees whose store still links a version the lock has moved past, acknowledged holds with their age, and what is new or closed since the previous run. A run that finds nothing still writes its history line. A weekly scheduled task runs it.
- `bun run advisory:sweep` is the daily digest's lockfile check as one deterministic step: it walks the four estate roots for manifests and lockfiles, never `node_modules`, matches each named package as a dependency key or lockfile entry rather than a substring, proves the match with a positive control, and records its row exactly once even when rerun.
- A mobile audit for Expo and React Native apps joins the audit catalog.
- The `ux-rethink` skill reviews a product's UX from first principles, separate from the run that produced it.
- The GitHub Pages site names its sections the way Spernakit and summon do, carries the family footer, uses the whole hero, and keeps its facts readable on a phone. Its files are tracked and licensed like the rest of the static surface.
- CI's browser-smoke job also crawls the panel at the phone viewport, with its own evidence files, so the 390px horizontal-overflow check is measured on every run.
- The Settings page refuses to enable network access when no access token is present in the environment or the existing config file, and says so. It no longer generates a token into `~/.aidd/config.json`.
- Every released database migration is pinned by content hash in the test suite, so a quiet edit to a released migration fails the gate instead of shipping under the same version.

### Changed

- A run that starts over uncommitted work below the dirty-tree threshold warns once, naming the count and the first paths and that `--worktree` avoids the risk; above the threshold it still refuses.
- The Director chat agent's preamble keeps the operator's policy and profile above a data boundary: the fleet summary, recipe catalog, conversation and every tool result are marked as quoted data, and run, project, recipe and file-read results carry a one-line marker saying so.
- A Direct AI fault the CLI cannot cure (a configuration 400, a provider 401 or 403) fails the Director cycle instead of falling back to a full CLI run.
- Audits are selected by what a project does rather than by its bucket, a rejected project profile file is named when it is ignored, and the audit catalog walks a definition's projects eight at a time and loads each project's profile once.
- The project page loads a tab's code when the tab is opened; the run list is fetched once per load; the shell stops polling the session count every three seconds and polls the sidebar counts once a minute so scheduler-driven changes reach the badge; the Skills page reads one definition at a time and the skills catalog leaves `SKILL.md` bodies out.
- The projects listing no longer sends run history, and the project code tree stats tracked files in batches.
- The build timestamp lives in `index.html` instead of the entry chunk, so a rebuild of the same source keeps every asset name and the immutable cache.
- `check:api-types` accounts for every frontend API module and holds the launch-defaults contract to its shared type; backend names and the run initiator are shared types rather than browser copies.
- Transcript retention bounds every file under `run-logs`, and purging a project removes its transcripts.
- The release runbook says that the screenshot capture step requires the analyzer's exit 0, which ties the retained web-vitals report to the built `dist`.
- Launch surfaces and the Runs page: a queued run holds the Launch controls, failed actions on the dashboard, recipes and runs say so, form dialogs ask before Escape or the backdrop discards typing, the JSON tree's expand toggle says whether it is open and names the group it opens, and paths, URLs, model ids, cron and arguments are not spellchecked by the browser.
- The light theme's accent and amber status text meet the text contrast floor, the "derived" label in feature details is readable in both themes, the saved theme applies before the first paint, and Space Grotesk ships as latin only.
- Desktop polish from the design sweep: project card metrics stay grouped at the card top, the Director modal transcript scrolls to its end, the filter toolbar readout wraps below squeezed controls, narrow approval summaries get the row width, the telemetry analytics split aligns with its nested grids, the directive persistence warning has its own hint row, the milestone form dialog content is inset from the panel border, the priority and source tracks fit their widest options, and the Projects table labels the failing feature count.
- Documentation: Git for Windows is required for the native-family backends and `AIDD_BASH` is documented; `--project-dir` is documented as defaulting to the current directory; the artifact catalogue lists `.aidd/tmp` and the prompt evidence screenshots; the tracked Caddyfile says what it needs before it works; the WebSocket contract page matches the invalidation table and the polling hooks; the audit definitions were corrected against their area owners' reviews.

### Fixed

- The panel refuses DNS-rebound and cross-origin requests on every route, a project config can no longer set the panel token, listener or Telegram channel, and aidd's own tokens stay out of project-owned commands.
- `start:web` confirms its own backend and `stop:web` kills only the recorded one; a writer lock whose holder started before this boot is reclaimed; a migration that leaves an orphan row is rolled back and named rather than recorded; metadata files are replaced whole and concurrent iteration writes no longer overwrite each other.
- Runs: a run stopped before it starts is recorded as stopped; a stop or kill requested while a run is still starting is honoured; a UI stop no longer rewrites the CLI's heartbeat record; a launch no longer erases a direct-CLI run's pending stop; a parked run reads waiting_approval on every path; a live run is told from a reused pid by its recorded start time; an unreadable process table is unknown liveness, not death; web startup spares a run still inside its startup window; a launcher-admitted isolated run never falls back to the live tree, and admission counts a run as isolated only when it really is; a run that deleted another run's leased feature records no longer classifies as a clean success; one running Director cycle and one active execution per task are held by unique indexes; a project runs one pipeline session at a time.
- Pipelines and the write guard: a stopped metadata-only step still checks its write boundary; an auto-fix attempt no longer decides a session's outcome; the guard reads git paths unquoted so a non-ASCII file is judged and reverted by its real name; a discarded file that was never committed is described as gone, not as reverted, and a discard whose revert failed no longer claims the committed version is in place; write violations are reverted only in a run's own worktree; both ends of a rename are tracked; `--write-allowlist` with no git baseline refuses to run instead of failing open.
- Native agent: the client keeps `finish_reason` so a cut-off turn is not a complete one; a provider HTTP 429 is classified as a rate limit with its reset time; a `cd` with no target, commands that print the environment, and a shell fed its commands through a pipe or redirect are denied; destructive git is judged by the words bash runs rather than one regex; the idle monitor no longer kills a tool call inside its declared timeout.
- claude-code: a run's final answer prints once, and tool output sits under the call that made it.
- Gates: `check:credential-disclosure` no longer reports a search inside a command substitution, an inspection's own printed text, a truncated heredoc, a boolean setting or a credential path that is only text as a disclosure, finds a heredoc terminator in a CRLF log, and knows the stores an external backend can reach; a torn smoke cache no longer fails every later `smoke:qc`; `check:max-lines` fails when a scanned root is missing; every test script must run in `smoke:qc`; editing the assertion catalog or an audit reruns the dependent checks; schema parity compares nullability, declared type and default presence per column and exempts only a true rowid alias; the shared-core writer takes the running checkout as owner wherever the targets live; untracked files are judged by the licence gate too.
- The doctor warns while the user config file still holds a credential and is accurate for custom providers; the scrub rules redact a password in a URL and five other credential shapes.
- Maturity run-next launches audits through the audit service; a suggestion carries only targeting args, never shell parameters; a cycle whose run is still queued at startup is re-attached; approving a parked feature clears the question it answered; a feature's completion is dated only when it enters completed; a directive in a folder outside Git has nothing to commit; validate mode no longer installs git hooks in the project it checks; a declined repository is no longer also reported as missing by the leak guard.
- Advisory audit: nested workspace lockfiles are audited, out-of-scope trees are separated from not re-checked ones, each tree's last audited state survives an interruption, each run record is reserved exclusively, a transport-shaped failure is retried once, and the sweep counts only files it could read and records its row under a lock.

### Security

- An agent process can no longer rewrite or delete remote history: a pre-push guard, armed only while `AIDD_AGENT` is set, refuses a non-fast-forward push and a remote deletion, and the native shell policy denies every force-push spelling up front. The guard is delivered to every repository in the estate by the shared-core sync.
- Dependencies resolved past their advisories: hono 4.13.11 (GHSA-5r4p-p66f-jhc7: `serveStatic` decoded a request path twice; aidd's MCP server uses only the stdio transport, so it never loaded `serveStatic`), `@modelcontextprotocol/sdk`, proxy-addr, source-map-js and smol-toml. `bun audit` reports no vulnerabilities at this release.

## [3.4.0] - 2026-09-29

### Added

- The Director and Telemetry pages show how fresh their data is and can refresh it, like the Dashboard, Projects, Profile Matrix and Runs pages already did. Before this they looked the same whether their numbers were current or an hour old.

### Changed

- Reading pages use a wider column: the docs rail grows from 61rem to 71rem, and running prose widens from about 46 to 56 characters a line to fill it.

### Fixed

- An initializer run on a project that already has its own `package.json` no longer copies aidd's root scaffold into it. Runs on Spernakit-derived apps left a stray untracked root `tsconfig.json` behind. A fresh project still gets the full root scaffold.
- Status badges no longer infer severity from a count. Five badges showed amber whenever a count was non-zero and emerald when it was zero, which the tone rules forbid at both ends. They now take their state from the data they describe.
- The dotted underline that marks a tooltip trigger now shows at every width. Above 640px it was hidden, so on a desktop a tooltip trigger looked like plain text even though it was focusable and opened with the keyboard.
- The Features table's Source column names the feature's category instead of repeating "Feature" on every row. A native select truncates rather than wrapping, so the category never fit.
- A command bounded by `timeout` is judged by the command it runs, not as a server probe. A run that read ten articles through `timeout 500 bun ...` was aborted as diagnostic thrash, although every call fetched something different. A bare `timeout` that only waits still counts as a probe.
- The docs outline highlights the section you chose. After following an outline link it usually highlighted a later section, and the last few links all resolved to the same heading.

### Security

- Transitive dependencies updated past current advisories: fast-uri 3.1.8, ip-address 10.7.1 and brace-expansion 5.0.12.

## [3.3.0] - 2026-09-27

### Added

- A repository can list private names it is allowed to publish in a tracked `.githooks/leak-guard-publishes`, so a public site can advertise sibling products whose names the leak guard keeps private everywhere else. The list is read from the staged index, an entry must match a private pattern in full, it never exempts the secret or home-path checks, and every commit it clears says so.
- Design sweeps no longer photograph secrets. A sweep runs against non-real credentials only, skips a surface that needs a real external credential to render, scans the page, its input values and its URL before each capture, and withholds the screenshot on a hit. A withheld surface is reported as a result rather than as missing coverage.

### Changed

- The tester, design-sweep, page-by-page and Spernakit dance skills use spernakit-browser as their default browser driver where it is installed, keeping agent-browser for targets where it has been measured to work. Each checks the tool by opening a real page of the target within 60 seconds instead of asking for its version, names the tool it used in its report, and cross-checks interaction claims in a second driver, with a real browser deciding when the two disagree.
- The TS_STANDARDS audit treats Spernakit's `package.json` as the toolchain version baseline, and its version table is now a dated snapshot rather than a second source of truth.
- Dependencies updated, including drizzle-orm 0.45.3, `@tanstack/react-query` 5.104.0, vite 8.3.1, puppeteer 25.12.0 and typescript-eslint 8.70.1. The scaffold and third-party notices follow them.

### Fixed

- Claude Code runs start with no MCP servers. They had inherited the operator's claude.ai connectors, adding roughly 30k tokens of unused tool definitions to every turn of every run and subagent.

### Security

- The leak guard finds its private pattern file through the Windows user environment when a session did not inherit the variable, and refuses the commit when a configured pattern file is missing or unreadable instead of warning and passing. `LEAK_GUARD_ALLOW_NO_PRIVATE=1` lets a single commit through on purpose, and the guard no longer suggests `--no-verify`.

## [3.2.0] - 2026-09-25

### Added

- Scheduled tasks can target a free-form Directive: a prompt with its own launch overrides and execution intent, run against one project, all projects, or no project at all. A directive a timer starts is shaped and recorded exactly like one started from the Directive dialog.
- A launch that would exceed the concurrent-run limits is queued instead of failing, and starts in order as slots free. A queued run spawns nothing and holds no worktree until it is admitted, and it appears beside running runs on the Runs page, the dashboard, the project run banner, and the sidebar count.
- A coding recipe whose coding step finds no work ends there. The review, remediation, and documentation steps behind it are recorded as skipped instead of re-reviewing an earlier session's commits, and a session reports skipped steps separately from completed ones.
- The benchmark interview task asks a question with planted defects and grades only the answer text, so a run that restates the question or dumps its transcript no longer scores.

### Changed

- A worktree run's merge conflicts are resolved outside the live checkout. The merge, and any agent resolving it, runs in a scratch worktree at the live branch tip, and the live tree only fast-forwards onto the finished result. A run whose live branch moved in the meantime parks for review.
- `--audit-all` skips audits a project's template or packages rule out. The Spernakit audit runs only on apps derived from the template, and the React and Convex audits only where a project manifest depends on `react` or `convex`. Audit health counts, the project audit list, and maturity scoring apply the same rule, so a project no longer loses maturity for an audit it cannot use.
- The Director keeps at most 20 suggestions per cycle, dropping the lowest-ranked first. The limit was previously an instruction to the model that cycles regularly exceeded.
- The run token budget counts cache reads at a tenth of their weight, which is how providers bill them, so a long run that mostly re-reads its context no longer looks like a runaway. The `audit-finding-review` skill keeps its parallel reviewers lean and re-checks only removals itself.
- A pipeline step waiting on its run is bounded by how long the run has been silent rather than how long it has been running, so a run that stays busy for seven hours is no longer abandoned at six.
- An initializer or onboarding phase stops once two consecutive iterations reach the same verdict. A roadmap that exists but cannot be read is now reported as unreadable instead of as a missing milestone.
- Benchmark runs record their exit code, and a provider refusal is scored as the provider being unavailable rather than as a wrong answer, including when older runs that recorded one are regraded.

### Fixed

- A run given a project directory that does not exist, or a configured root that has no `.aidd/` of its own, is refused instead of scaffolding a project at the mistyped path.
- A run continues after the provider connection drops mid-request, which Bun reports with no error code or HTTP status.
- Grok 1.x tool calls and results are parsed, which restores tool activity and flailing protection on that backend, and its token usage is counted once instead of twice.
- Stopping a launched app, or the app crashing, also stops the detached servers it started, so a dev server no longer keeps its port after the app is gone.
- Records a run writes after its agent stops, such as a parked feature's context and roadmap stamps, are committed at run end in projects that track `.aidd/`. Records the operator already had changed are left alone.
- Pipeline session metrics no longer appear as untracked files in projects scaffolded before `.aidd/runtime/` was ignored.
- A stale Director chat session returns 404 instead of an error the panel retried three times, a blank chat message returns 400, and a tab whose session was deleted elsewhere moves to the current list.
- Run logs print object error details as JSON rather than `[object Object]`.
- The system metrics retention sweep uses an index instead of scanning the whole table at every backend start.
- The Telegram bridge no longer crashes while redacting an error whose message is read-only.
- Scaffolding no longer tries to copy a shared file onto itself.
- The credential-disclosure gate no longer reports a permission-denied read as a disclosure.
- Test suites no longer write into the live AI-call log.

## [3.1.0] - 2026-09-19

### Added

- The sidebar shows a count beside Projects, Scheduled, Recipes, Skills, and Audits, matching the size of the list each page opens on. Scheduled counts active tasks because that is its default filter, and the three catalogs count everything because they open unfiltered. The numbers come from one `/api/v1/nav-counts` request, so mounting the shell no longer pulls the full audit applicability scan onto every page.
- Feature priority is editable from a feature row. The choices come from roadmap order, and priority stays aligned with the milestone through the existing update flow.
- A feature's category source is editable from the desktop and stacked feature rows. Audit and remediation sources stay read-only and say why.
- The app brand shows the running version beneath the aidd wordmark. Collapsed navigation stays icon-only.
- A spec that enumerates its own feature inventory, by naming IDs, listing a table, or stating a count, is materialized exactly. The initializer no longer pads the set to twenty, splits its entries, or parks the run over the count, and the spec's acceptance clauses become each feature's steps.

### Changed

- The Projects search bar filters by assurance profile instead of sync state, using the labels the cards already show. The URL parameter is `profile`, and old `?sync=` bookmarks resolve to the unfiltered list. Cards, the table's Sync column, and Project Detail still show live sync state.
- The benchmark matrix moved to v3 cohorts covering gpt-5.6 luna, terra, and sol, claude-opus-5, claude-fable-5-1, glm-5.3 with a new xhigh split, and a new grok-4.6 cohort. Per-family pricing, reasoning-effort normalization, and the tokenizer and long-context cost caveats are documented in `benchmarks/README.md`. Local-model guidance covers LM Studio only, and `validate` is out of the primary agentic tasks because it resolves to a no-model control mode that padded every composite at zero cost.
- Initializer completion requires a clean `git status --porcelain`, with non-ignored `.aidd/` blueprint files staged like any other work. The previous wording let a run treat its own uncommitted blueprint as validated local state.
- Skill contracts require source evidence for a claimed workflow and explicit directive completion, so a partial artifact cannot certify a successful run. Recipe requests route through an actual recipe launch.
- The `commit-bundles` skill works on a plain Git repository. Its metadata steps are conditional on `.aidd/` being present rather than refused outright.
- Model references name Fable and Astra in place of Opus and Sol.
- The first page load is smaller. Optional frontend UI is deferred while keeping its accessible fallbacks.

### Fixed

- `check:docs` reports a link to a gitignored file as broken. It resolved links against the working tree, so a link that passed locally failed in CI, which clones a fresh tree without the file. A waiver marker with a reason still suppresses the finding.
- The Projects table uses the full content column. Table view capped the toolbar and the results card at 80rem, so from about 1568px of viewport up the table went on scrolling its optional columns inside a 1280px box with empty screen beside it.
- An initializer that parks its blueprint on a product-owner question completes the run and names the parked records in its summary, instead of spending every remaining iteration re-reading the same open blocker.
- An initializer interrupted mid-blueprint resumes that phase. Preflight read a project as coding-ready once one product feature, `spec.md`, and the changelog existed, all of which an initializer writes long before it has a roadmap, so the next run built its first feature on a half-made blueprint.
- The prompt no longer tells a run that uncommitted `.aidd/` metadata is gitignored. A from-idea project has no `.aidd/` entries in the index until the initializer commits its blueprint, and the wrong answer kept those files out of every commit, so the tree never came clean.
- Credential-disclosure detection drops two false positives. A committed dotenv template names variables and holds no values, so the dist, example, sample, and template suffixes are excluded, and a Codex `file_change` record lists paths without content, so pairing a call with a result on it blamed whatever command output came next. Disclosures are also matched to the tool result that produced them, so credential inspection metadata and source search hits are no longer reported.
- Installing aidd's own history-guard hook is no longer charged to the agent's write allowlist. The install ran outside the gate every other scaffold copy passes through, so a metadata-only session failed on infrastructure writes it never made. Reverting a write violation now restores from the baseline commit rather than from the index, which had restored a staged path to exactly what the run staged, and both callers report which paths stayed dirty instead of printing that writes were reverted regardless.
- Long Director replies reach Telegram, and the bridge honors flood waits.
- The bash workspace policy no longer loses a command separator to a backslash-escaped quote. The tokenizer read `\"` outside quotes as a quote opener, so the span never closed and the rest of the line collapsed into one token: in `printf x \">/dev/null; cat ../outside.txt` the second command was never examined, and whether it was denied came down to how the host platform happened to resolve the swallowed blob. Both characters now stay in the token, so the separator survives and a Windows path keeps its backslash.
- Workspace shell policy allows a literal `>/dev/null` output sink, so commands like `grep ... 2>/dev/null` are no longer denied for resolving outside the workspace root. The masking is quote and backslash aware, and `>/dev/null/../x`, quoted suffixes, expansions, input redirects, and `/dev/null` as a plain argument stay denied.
- Codex turn usage recorded after the completion marker reaches iteration metrics, including when the matching commit has not landed. Single-agent and triumvirate execution both drain it.
- The runs page aligns the active and history column widths, and paginates execution history at five merged entries per page with previous, next, and direct page selection.
- `spernakit-bump` orders its clean release captures.

## [3.0.2] - 2026-09-09

### Changed

- The operational documentation now describes what aidd actually does with a project. Managed writes are scoped, but that is not a host-level filesystem boundary: an agent or recipe shell command runs with your account's permissions. Completion recovery can commit source changes in an existing project after checking that the dirty paths were clean at run start, were recorded as written by the run, and pass the project's gate. Operator-configured shared directories and files can overwrite matching files during scaffolding, unlike the bundled starter files. A test suite fails if any of those claims drifts back.
- Quickstart no longer calls the metadata checks non-mutating. `--check-features` and `--check-artifacts` leave application code alone, and `--check-artifacts` writes `.aidd/.artifacts-check.json`.
- The deployment reference documents the postinstall frontend build, that restarting the backend does not rebuild the UI, and the backend's own log check every 30 seconds with its 10 MiB threshold, five archives, and 30-day retention.
- In-app documentation is more honest about limits. The FAQ explains that local storage does not keep prompts and project content off a remote provider, that a recent heartbeat means a run is still reporting rather than making useful progress, and that unattended launches require both the paused Director fleet cycle and Suggestion Auto-Launch to be turned on. Getting Started adds a step for reviewing run output, file changes, and validation evidence before accepting a result. The Dashboard page documents the Fleet Maturity and Recent Activity cards.
- Recipe badges, the re-intake card, and the Settings sections now state their consequences before you act. Built-in recipes can have their steps edited but not be renamed or deleted, a metadata-only recipe requests an `.aidd/`-only write allowlist rather than a shell sandbox, re-intake returns existing backlog and in-progress features to approval, saving a network-access change restarts the panel, and the Director chat file-edit permission also covers Telegram.
- The public site pages were rewritten with corrected privacy and validation claims, the right Bun version requirement, a working Flask example, the workflow section ahead of the backend comparison, and a screenshot of the real dashboard in place of generated artwork.
- The `humanize-docs` skill is now a review-and-edit contract rather than a rewrite instruction. It establishes voice from real samples, decides how much editing the text needs (including leaving good prose alone), and treats factual scope and required coverage as outranking style heuristics.
- The `devdiary-update` skill accepts explicit repository paths, names its default scan roots, recognizes worktrees whose `.git` is a file, and deduplicates repositories by their resolved top-level path.

### Fixed

- A project reached through an aliased path (a Windows `subst` drive, a symlink, or a junction) is recognized as owning its own Git repository. Repository ownership is now decided by an empty `git rev-parse --show-prefix` instead of comparing `--show-toplevel` against the path aidd was given, which never matched. Previously the history guard could try to re-initialize an existing repository, and every commit a run made went unattributed.
- Test coverage results survive the same aliased paths. Coverage source paths resolve through the filesystem before the inside-the-project check, and when one source appears under more than one LCOV record the fuller measurement is kept instead of being overwritten by a barely-exercised duplicate.
- A project with no runs and no pipelines no longer shows an animated "Preparing blueprint" spinner. Blueprint readiness reports incomplete setup and names the missing onboarding artifacts; progress wording appears only when a run or pipeline for that project is actually working, and a finished run can no longer leave a stale spinner behind.

### Security

- Installs now resolve hono 4.13.5 through the Model Context Protocol SDK. Three moderate advisories applied to the earlier version: `toSSG()` could write files outside its output directory, deeply nested dot-notation in `parseBody()` could exhaust memory, and the query parser read parameters that appeared after the URL fragment.

## [3.0.1] - 2026-09-08

### Changed

- The About page and page metadata now describe aidd consistently as a local control panel for planning, running, and auditing AI coding work.

### Fixed

- Project intake documentation now lists all four existing lanes and explains that the template lane always includes Spernakit.
- Release validation now preserves public changelog history while rejecting duplicate, out-of-order, and pre-baseline entries.

## [3.0.0] - 2026-09-07

Initial public release. aidd is a local-first orchestration runtime and control panel for running
AI coding backends against one project or a whole fleet, with structured results, audits, run
history, and telemetry kept on the operator's own machine.

### Added

- **Runtime and backends.** A pure TypeScript orchestration engine on Bun 1.4.2 that drives ten
  backends: the native OpenAI-compatible client (any hosted provider, plus Ollama and LM Studio
  locally) and the Claude Code, Cline, codex, grok, kilocode, and opencode CLIs. Every run produces
  structured iteration artifacts under `.aidd/`, and one launch-target resolver decides the CLI,
  model, and reasoning effort for every surface that starts work.
- **Local control panel.** Dashboard, Projects, Runs, Director, Pipelines, Scheduled Tasks, Audits,
  Skills, Recipes, Telemetry, Diary, Settings, in-app documentation, and an embedded terminal with
  persistent PTY sessions, all served on loopback for a single operator. Page rails, tables,
  filters, focus treatment, overflow cues, and responsive breakpoints are consistent across every
  workspace, and Markdown surfaces render tables, inline code, lists, and definition content
  without losing their structure. The About page identifies both the runtime and the frontend
  build.
- **Projects.** Four creation lanes: create fresh, scaffold from a registered template, clone a
  GitHub template repository with fresh history, or ingest an existing codebase. A directory carrying its own `.aidd` metadata or an active run is
  enumerable as a project at any allowed root. Every project path has one canonical spelling
  across discovery, runs, schedules, diary entries, launches, telemetry, deletion, and move checks.
  Feature lists show Added and Completed dates, sort on every column on desktop and mobile, and
  keep the chosen ordering in the URL. The
  project History tab interleaves feature, remediation, audit-finding, run, and diary events in one
  descending timeline, ordering a diary entry by when it was written rather than by the calendar day
  it describes, so an entry lands among the runs it narrates instead of beneath all of them. A
  project's repository panel lists tag names beside its other refs.
- **Project maturity.** Every project is scored across seven stages, from Specified through Shipped,
  from the artifacts it actually has: each required artifact reports whether it exists, is fresh, or
  has gone stale past thirty days, audits contribute their report freshness and last pass or fail,
  and the project's assurance profile decides which audits apply. The current stage is the first
  incomplete one, with the next artifact named and a one-click invocation to produce it. A project
  may skip artifacts that do not apply to it, and skipped artifacts count as complete. The fleet
  dashboard carries the projection as two cards: fleet Maturity, and a fleet-wide Recent Activity
  list whose rows name and link to their projects. Both are served from the bounded dashboard
  summary rather than the full project list, and both render their own loading, error, and empty
  states without disturbing the cards beside them. The Director defers audit-class work for a
  project below the `engaged` stage by capping its risk rather than hiding it, and records the
  stage and the deferral on the work item so the reason is legible.
- **Runs.** Every run records the skill, audit, recipe, or directive that drove it, with a
  canonical content hash, and who started it: Operator when a person asked — a Launch click, the
  CLI, an MCP call, a request to the Director, or Run now on a scheduled task — and Automatic when
  aidd decided, such as a scheduled occurrence the timer fired, a catch-up sweep, an automatic
  Director cycle, or an auto-chained follow-up. The answer is decided where the launch happens
  rather than inferred from the surface it arrived on. The Runs list carries the badge and filters
  on it, the detail panel states it, and `get_run` and `run_output` return it; a run with no
  recorded initiator reads as Unknown rather than being guessed at. Run and pipeline views keep
  nested steps with their parents, report progress and liveness from current evidence, page
  through oversized transcripts, and drop Claude Code's `tool_progress` heartbeats from the parsed
  stream while Raw view and Copy all keep the verbatim transcript. Model tags containing an
  underscore, such as `llama3.1:8b-instruct-q4_K_M`, are accepted. The run detail panel
  states the run's source — CLI, Director, or Web — with the same label the table row used, and
  reports the final checks the run recorded (smoke:qc, typecheck, build, and format) through the
  same presenter the project History uses, so the two cannot drift. Runs that predate the local
  iteration ledger, runs with no recorded checks, and a failed metadata request each read
  differently instead of collapsing into one blank state.
- **Run safety.** A live feature lease protects its record from concurrent deletion or
  consolidation; if a record still vanishes, the owning run finalizes its evidence and reselects
  work. Detached-run teardown protects its own process tree and rejects a parent link whose child
  predates it, so a recycled process id is never mistaken for a run to reap. A batch audit's
  reports survive the CLI dying in the seconds after it emits them: recovery writes through the
  same path the CLI uses and still validates whole reports.
- **Fleet Director.** A profile, on-demand and scheduled cycles, ranked suggestions, and a
  tool-calling chat agent. Each suggestion keeps the rank its cycle assigned, so the list reads in
  the order the Director chose rather than in whatever order rows happened to be written, and a
  suggestion with no rank sorts last instead of showing a zero. The Director can launch the
  suggestions an automatic cycle just produced, off by default and bounded by rank, risk level, a
  per-cycle ceiling, an allow-list of the recipes it may start, and one suggestion per project per
  cycle, with a busy or dirty working tree standing a project down. The allow-list holds `coding`,
  `remediate-bugs`, and `remediate-audit-findings` by default, each of which takes one named
  artifact and finishes; anything else is left for a person to launch, and so is a recipe name that
  matches nothing. Setting it empty keeps auto-launch to plain runs. A project counts as busy for as
  long as a recipe-backed session lives, the ceiling counts launches that actually started, and
  bounds are evaluated before any launch is attempted. Each cycle records what it launched and what
  it passed over, with a reason for each, shown on the cycle in Recent Cycles with every entry
  linking to the run or pipeline session it started.
- **Scheduled tasks.** Durable local cadence for recipes, skills, audits, and Director cycles, with
  catch-up sweeps, Run now, and per-occurrence outcomes. Persisted scheduled-execution and
  Director-suggestion values are guarded by named database checks.
- **Audits.** Built-in security, architecture, performance, and other audits whose findings flow
  into the backlog with stable fingerprints and an append-only lifecycle ledger. Operators can
  dismiss a finding with a reason, record remediation and recurrence, and compare audits by
  acceptance, recurrence, revert rate, and cost per accepted finding. Outcome accounting assigns
  one terminal bucket per fingerprint, attributes bundled-run cost, bounds recurrence, reports
  degraded ledger coverage, and checks reverted commits incrementally per project. Audit evaluation
  has a planted-defect harness with locality-aware scoring, reproducible attestations, and
  precision and recall floors. The WATERMARK audit checks repositories for hidden provenance,
  credential-like artifacts, and suspicious text or media markers.
- **Recipes and pipelines.** File-backed recipes with `aidd-cli`, `skill`, `shell`, and
  `recipe-ref` steps, runnable from the panel or the CLI. Recipe names are unique, nested recipes
  resume after the web panel restarts, and each pipeline session has an exact per-session metrics
  path under `.aidd/runtime` with a bounded lifetime and a reserved `sessionMetricsPath`
  parameter, so concurrent pipelines never read each other's reports. Each attempt at a step is
  persisted separately, so a retried step reports the failure that provoked the retry alongside the
  attempt that succeeded, and an auto-fix run is recorded as the attempt it followed. The bundled
  catalog includes a frontend-polish recipe that chains desktop and mobile sweeps, remediation,
  testing, and release documentation. The template-maintenance recipes take a required `bumpHint`
  so the version step is deterministic rather than inferred, and they refuse to run when the target
  project is the template they propagate from.
- **Skills.** A bundled Agent Skills catalog with categories, managed imports, support files, and
  one-shot invocation. A skill package created or edited by an aidd skill also maintains its
  `agents/openai.yaml` presentation metadata, and packages written before that rule keep working
  without it; the pointme skill turns a stated goal into one or two exact skill or recipe
  invocations.
- **Telemetry.** Local invocation telemetry that compares skill revisions by outcomes, duration,
  tokens, and revert rate, with a usage dashboard. Web vitals are attributed to the route a metric
  belongs to, a layout shift records the element that moved, and a burst of invalidations from a
  fleet-wide fan-out collapses into one refetch per query key. Cost is aggregated by project on the
  server across the whole selected window, not summed from the visible rows of the Recent
  invocations table, and a project with invocations but no reported cost shows its coverage as
  unavailable rather than as $0.00.
- **Feature records.** `notes` on a feature record survives an append whether it is missing, a
  string, or an array, and readers accept both persisted shapes.
- **Remote control.** An MCP server for MCP-capable agents and a Telegram bridge for the phone.
- **Quality gates.** Web smoke assertions follow explicit label and control associations, persist
  page assertion failures in the structured report, and return one verdict across the process
  exit, JSON, and Markdown outputs. Startup, build, lint, dependency, and artifact gates report
  their real failures with diagnostics intact. The test runner isolates process-, socket-, and
  global-state tests from the parallel pool, watches for stalled phases, and keys cached quality
  steps on the inputs they actually read.

- **Content rails.** A page declares how wide its content should be instead of every surface
  deciding for itself: 80rem for workflow pages, 61rem for long-form reading, and full width for
  catalogs and data tables. Page headers, filter toolbars, commit bars, and cards read that
  declaration rather than carrying their own.
- **Phone commit bars.** Editor surfaces pin Save and Discard to the foot of the viewport on a
  phone, so a long form no longer leaves the control that commits it above the fold.
- **Filter counts.** A filter toolbar says how many filters are in force, and a surface with
  nothing to filter no longer opens an empty filters dialog.

### Changed

- **Release evidence.** Each screenshot attempt has its own directory. The tag guard requires a
  successful full crawl and analyzer result at 2250×1309, bound to the tagged commit, clean source
  tree, production build, route contract, and exact image inventory. Partial diagnostics cannot
  replace the full attempt, and old or changed evidence cannot authorize a new tag. Release
  instructions use the canonical full-suite test command and require a rebuild and fresh capture
  after constructing the first public source root.
- **Desktop reading.** Table headings stay above pinned identity columns, audit navigation restores
  catalog context, and run names retain the available width. Definition lists, reports, interview
  prompts, Director chat, profile labels, scheduled occurrences, and approval descriptions give
  their content room to read. Diary days share column tracks, and About retains its full prose.
- **Pipeline headings.** The Steps collection uses a section caption while individual steps keep
  readable titles and semantic nesting. A single step hides its repeated recipe name only when the
  names match; a distinct step name remains visible even when duplicate timing details are hidden.
- **Configuration contract.** Removed the unused `initModel` / `--init-model` surface and the
  persisted-but-never-executed `web.templates[].validationCommand` field before the first public
  tag. The exhaustive example now contains only accepted keys, and the configuration reference's
  complete Default column is checked against the runtime defaults rather than treated as
  unverified prose.
- **Startup weight.** The control panel's first paint loads about 162 KB of gzip-compressed
  JavaScript and CSS instead of 226 KB, under the 170 KB ceiling the performance audit sets. The
  project report dialog, launched-run toasts, the command palette, and the confirmation dialog are
  mounted the first time they are needed rather than with the shell, and the critical-path gate
  enforces the gzip ceiling directly while ratcheting its brotli figure downward on every pass.
- **Dashboard payload.** The dashboard reads one summary endpoint
  (`GET /api/v1/projects/dashboard-summary`) shaped for its cards instead of the full project
  list, which brings the initial fleet payload under the 1 MB page-weight budget. A launch or run
  that changes a project's state refreshes the summary along with the list.
- **Web vitals.** The System Metrics page and the web crawl report the 75th percentile of each
  metric, and every crawl report names the build it measured, so a report taken against a bundle
  other than the one on disk is refused instead of read as a pass.
- **Bundle analysis.** `bun run build:analyze` writes a chunk composition report under
  `data/build-analysis/`, and `check:bundle-analysis` runs as the last smoke:qc step. The report
  carries a hash of the assets it measured, so one left over from another build of the same
  revision, or from a `frontend/dist` rebuilt afterwards, is refused instead of read as current.
- **Source install.** `bun install` builds the control panel after installing dependencies when
  the frontend sources are present and `frontend/dist` is missing or stale, so a fresh clone can
  start the panel without a separate build step. `AIDD_SKIP_POSTINSTALL_BUILD=1` skips it. Source
  archives carry the commit they were cut from, so the build works outside a Git checkout, and the
  release workflow installs an export of the tag for real rather than trusting a stubbed build.
- **Web backend logs.** The detached backend's log files rotate at 10 MiB and keep five archives.
- **Run admission.** A run that writes to a project checkout (coding, interview, todo,
  triumvirate, and a directive that is not read-only) is admitted only when no other run is live in
  that checkout, whatever the configured per-project ceiling; worktree-isolated and read-only runs
  keep the configured concurrency. The ceiling is reserved before the run process starts and
  released if the spawn fails, so a rejected launch can no longer leave an untracked process
  behind.
- **Director identity.** Suggestions and prioritized work name a project by its route identity
  rather than its folder name, so two checkouts that share a basename cannot be confused, and a
  suggestion whose project is ambiguous stays pending rather than launching against either.
- **Audit profiles.** A profile rule may match on `derivesFromTemplate`, `hasCliBinary`,
  `publishesReleaseArchives`, and `shipsContainerImage`; those facets were accepted by the
  schema but ignored at match time.
- **Pending states** use a real ellipsis character, and image previews declare their intrinsic
  dimensions so the layout does not shift when they load.
- **Recipes and pipeline visibility.** A step's hooks, conditions, and full execution policy are
  shown on the read view instead of only in the editor, step conditions persist through a save,
  and a recipe that would form a cycle is rejected before it is written rather than at run time. A
  step name that is not yet valid reports its error when the field is interacted with, not while
  it is being typed. The recipe catalog describes mixed-step recipes for what they contain, and
  the creation hint points at the root catalog. Nested pipeline steps state their hierarchy, and
  pipeline progress counts only steps that actually completed.
- **Retried steps across a restart.** A step's retry phase and attempt ordinal are persisted, so a
  web restart in the middle of a retry resumes the same attempt sequence instead of restarting the
  count. A retried step stays in flight across the restart rather than being resolved from the
  first attempt it can find.
- **Settings validation.** Application roots are rejected before Save when they are blank,
  relative, missing, unreadable, or not a directory, with the offending root and the reason shown.
  Provider base URLs are validated for scheme. Changing a listener setting says plainly that a
  restart is required. Drafts survive a tab switch, and navigating away discards a draft instead of
  silently carrying it to the next screen.
- **Interviews and notes.** An interview draft survives a tab switch, a legacy responses file with
  linked answers parses as its real answers rather than as zero, and the project notes editor
  reports its length limit before the write is refused.
- **Timestamps and units.** Dated values render in the timezone their source recorded rather than
  being reinterpreted by the viewer's locale, same-day diary releases order by their recorded
  sequence, and Bun heap size and capacity are read from JavaScriptCore as one validated pair, with
  an explicit unavailable state rather than a plausible-looking zero.
- **Telemetry links and shares.** A telemetry link keeps the resource id it was built from, a
  retired resource is named without being linked to a page that no longer exists, invocation
  percentages reconcile against their own total, scheduled invocations record the source that
  actually started them, and the agent-output charts share one scale so two panels can be compared
  by eye.
- **Director accuracy.** Only a pending suggestion can be dismissed; a dismissal of one that has
  moved on reports a conflict rather than appearing to succeed, and only pending suggestions count
  as open while a launched suggestion keeps its output link. The Director's file tools resolve a
  project by its route identity rather than by a name that may be ambiguous, and the Director
  surface reserves its hydration geometry so the panel does not jump as it loads.
- **Audits.** A health figure with no denominator reads as unmeasured rather than as zero, an
  audit's existing reports are retained while it is disabled, and the shared disabled-state help
  explains why a control is unavailable.
- **Projects.** A move is guarded before it is performed, deleting a project requires reconfirming
  the delete mode, and local run history shows its capped subset against the lifetime total and
  agrees with finalized run accounting. The language count covers the whole repository while the
  list states its six-row display limit. Feature launch eligibility is shared between the Features and Dependencies
  surfaces, so an ineligible launch is guarded on both. A saved profile refreshes the listings that
  depend on it, and project tables reach every column on a phone.
- **Skills and documentation.** A skill description over the catalog's length limit is refused at
  write time, bundled skills show the source path they were installed from, the skills catalog
  returns to the position it was left at on mobile, and the in-app documentation distinguishes its
  current navigation axes. Release documentation records the source install lifecycle, and release
  notes may not claim live-backend coverage that no run proved.
- **Design system.** Semantic tone is hierarchical and a kind badge never asserts a status;
  typography follows one identity contract, and a badge in a constrained row keeps its identity
  rather than truncating to an ambiguous stub. Page rails are governed by content type, card
  headers separate status from commands, filter toolbars place their readout consistently and are
  responsive by default rather than by opt-in, tables measure to intrinsic width instead of a fixed
  cap that clipped columns, dropdown menus render on an opaque panel, page header actions align to
  the title, shared primitives keep their accessible roles and names, tooltip disclosures are
  reachable from every input, and an unbreakable machine string is contained by a character-level
  break rule instead of escaping its container. Markdown rendering is controlled by named modes
  rather than boolean flags.
- **Touch and pointer.** Coarse-pointer affordances are provided where hover was the only route to
  information, mobile touch targets no longer collide or satisfy their size on one axis only, the
  data-freshness readout stays inside the mobile viewport, maturity descriptions wrap, the sidebar's
  active destination stays clear of its edge mask, and the terminal's mobile tab controls remain
  usable. The terminal resends its geometry when its socket opens.
- **Roadmap grading.** The milestones callout no longer adds two different counts together into one
  blocking figure. Unmapped feature directories stay blocking, because they stop every coding run;
  a cross-milestone dependency violation is graded by whether its feature is finished, reading as
  unreachable when work would genuinely be stranded and as out of order when it would not.
- **Metadata writes.** Runtime writers preserve the on-disk formatting of tracked JSON, so a
  metadata update does not rewrite a file the repository formats.
- **Health endpoint.** `GET /api/v1/health` answers `{ status: 'ok' }` behind the same request-id,
  security-header, data-trace, access-token, and remote-origin plugins as every other route. The
  deployment health check, the web smoke lifecycle, and the MCP client's startup probe all use it.

- **Empty regions.** An empty list now says which kind of nothing it is: nothing exists yet, a
  filter matched nothing, or the request failed. All three used to render the same sentence.
- **Card structure.** Cards route their content through named slots instead of hand-rolled
  markup, heading ranks stop colliding inside a card, and the accent-filled button variant is
  documented as the one action a surface exists to complete.
- **Phone density.** Interactive controls carry a 44px floor, tab strips that used to wrap
  collapse into a compact select, and container-query steps are set to the width the content
  actually needs rather than a round number. End alignment now drops at the point the layout
  changes axis, so a control is never stranded against the right edge of a row it has to itself.
- **Number fields.** Recipe and settings number inputs use a stepper with real buttons rather
  than the browser native spinner, which cannot be hit at phone width.
- **Reading measure.** The 46-character prose measure is opt-in, so a markdown block inside a
  wide row takes the row instead of projecting a narrow reading column across it.

- **API compression.** Large JSON API responses negotiate their own encoding and send
  `Vary: Accept-Encoding`, so a big projects or runs payload arrives compressed rather than raw.
  Small responses stay uncompressed.
- **Fleet Git status.** Status for every project is collected with bounded subprocess concurrency,
  a per-command timeout, and a short single-flight cache, instead of one Git process per project on
  every request.
- **Projects list payload.** The projects collection no longer carries a per-feature status array
  that no list consumer read. Project detail still returns it where it is used, and the project
  pickers ask for names and paths only.
- **Activity badges.** The navbar pipeline badge reads a dedicated active-count endpoint at the
  shared activity cadence instead of downloading a full session page to compute one number.
- **Quality gate ordering.** Checks that fail often run before slow checks that rarely do, the run
  reports a cold-run time projection before it starts, and the workspace lint invocations run
  concurrently rather than one after another.
- **Database constraints.** Every column holding serialized JSON has a named `json_valid` check,
  the closed enum columns have named domain checks, and foreign keys are named rather than
  anonymous, so schema parity can compare them against a fresh database. Migrations apply one
  prepared statement at a time, so a constraint failure partway through a file cannot pass unnoticed.
- **CI evidence.** A failed browser smoke run keeps its crawl, analyzer, backend, and detached
  process logs as downloadable artifacts, and successful crawl output is retained so Web Vitals can
  be compared across runs.
- **Coverage floors.** Frontend module and scripts line floors were raised to the levels actually
  measured, and the gate warns when a floor drifts more than six points below measurement.

### Fixed

- Application-root validation waits for the current form values to settle, avoiding requests for
  the previous blank or edited roots. Save errors name the Settings tab that needs attention.
- Provider credentials distinguish keeping, replacing, and clearing a saved key. Clear and Undo
  are explicit actions, and removing an unsaved replacement keeps the stored key.
- Project creation explains required descriptions immediately but waits until the field has been
  left before showing its error. Intake filters and backend timeout fields fit their available
  width. A successfully loaded empty fleet clears stale root filters without treating loading as
  an empty result.
- Artifact totals and health exclude records marked not applicable from missing counts and use
  the same classification as the inventory rows.
- Phone Save and Discard controls remain reachable across editors, including both Settings and
  its independently saved Director Profile. Documentation outlines remain reachable at narrow
  widths, dependency graphs use the available viewport, and long identifiers stay inside grids.
- Browser crawl checks select the visible responsive feature filters, so a hidden desktop or phone
  copy cannot cause an otherwise usable page to fail its assertions.
- The bundled Vite template runs `create-vite` from the target directory against `.`, avoiding the
  mangled directory name produced when create-vite receives an absolute Windows path.
- A completed automatic Director cycle records its auto-launch decision in the database before
  any launch, so a web restart in the middle of that decision resumes it once instead of losing
  it or repeating it.
- The queries the control panel refreshes after a socket reconnect are derived from the same table
  the live event handler reads, so a query a live event refreshes cannot be skipped after a
  reconnect; `run-output` and the Director fleet summary were.
- Multi-line interview answers written from the panel survive the round trip through
  `.aidd/responses.md` intact instead of keeping only their first line.
- The run console disclosure and the scheduled task form's unsaved-changes state are derived from
  their inputs instead of mirrored through effects, and every core list query shares the retry
  policy that stops retrying on a 4xx response.
- The shared project instructions file no longer trips the self-contained source release gate.
- A path outside the configured allowed roots answers with a validation status instead of a 500,
  at every call site rather than at the ones that wrapped the check by hand, and the project
  create lane stops offering a spec path the server will refuse.
- A heartbeat-reaped run reports that it was reaped instead of showing an undecoded `Exit -1`
  sentinel, while genuine non-zero exit codes are still decoded and shown as before.
- Diary run rows classify their outcome through the same shared classifier as the Runs page and
  project history, from the run's authoritative status, stop reason, exit code, and summary, rather
  than rendering the raw database status.
- The project history stops offering a link for a CLI-only run that has no page to open, a
  rejected launch leaves no partial transcript behind, and the runs surface explains when output
  is unavailable rather than presenting an empty console as a completed one. Run history summaries
  are given the width they need before the columns beside them.
- Recipe execution intent has a single writer, so the panel and the runtime cannot record
  different intents for one step.
- Data-trace string previews are scrubbed for secrets across the whole value before truncation,
  and projected identifiers are scrubbed before entering the trace header.
- The remote-access warning describes a remote listener as token-protected rather than as open.

- The settings tabs report save state in words a person can read, rather than printing an
  internal query key where the status line goes.
- The execution-identity badge lab measures the element the text actually overflows, so its
  clipped verdict can fire instead of always reporting a fit.
- Diary rows no longer paint a status badge over the entry title.
- Each sortable header on the audits catalog sorts the column it labels, and the applicability
  legend renders on the page instead of hiding inside a filters dialog.
- A resumed pipeline session rehydrates its root invocation before running a step, so nested
  telemetry rows record a parent invocation alongside the parent resource they already wrote.
- Surfaces that read live data fail visibly rather than quietly: the dashboard project metric
  says when its request failed instead of reporting zero, the terminal distinguishes an
  unreachable service from an idle one, a run project selector keeps a value that is not in its
  option list, a saved filter value is normalized when it is stored rather than when it is read,
  a scheduled task states when its scope and target cannot be combined, and the raw JSON view of
  a feature shows the keys the record actually holds.

- Stopping one run stops only that run. The signal is run-scoped, the explicit project-wide stop is
  still available, and a run that loses the race to finish is no longer recorded as completed by a
  sibling.
- Startup recovery contains failure per Director cycle. A cycle that cannot advance is failed and
  reported on its own instead of stopping backend startup or holding the idle gate.
- Process termination on Linux and macOS enumerates a run's actual descendants rather than assuming
  they share a killable process group, so the quality gate can finish on the platform CI runs it on.
- Installing the package fails when Git hook installation fails, rather than reporting success with
  no hooks in place.
- Static responses prefer Brotli at the level the critical-path budget was recorded against when the
  client rates encodings equally.
- The project detail browser chunk no longer pulls validation schemas in through the shared feature
  barrel.
- The GitHub Pages deployment job has a 10-minute timeout.
- Diary timeline columns come from one shared model used by both the grid and the row cells, so a
  new filter or column cannot leave the two disagreeing.

### Security

- Launch-context probes apply the outbound request guard immediately before fetching, including
  alternate encodings of cloud metadata endpoints.
- Telegram and channel transports reject redirects, validate every constructed URL, and apply
  finite request bounds.
- Vulnerable dependency resolutions were upgraded and temporary overrides removed once the normal
  dependency graph supplied the fixes. Hosted CI runs Bun's dependency audit, and
  distributed media is scanned for C2PA and JUMBF markers. The source-release license inventory
  classifies every bundled Spernakit Dance reference file.

- The native agent's shell tool checks command text and recognized path arguments and destinations,
  rejecting detected escapes through relative segments or symlinks.
  Variables are judged by value rather than spelling: a reference the command itself sets is
  expanded before the check, `$PWD` counts as the project root, a reference to anything else
  (`$TEMP`, `$SystemRoot`) is refused because its value cannot be seen, and the rewrites only
  bash can perform (brace expansion, `${...}` operations, `$'...'` quoting, `read`, dot-globs)
  are refused outright.
  **Accepted limitation on Windows:** this is lexical enforcement, not an operating-system
  filesystem sandbox. An invoked interpreter can construct paths at runtime, read outside the
  workspace, and access the inherited home directory. The interpreter escape remains unresolved;
  the risk is accepted, not fixed or dismissed. Recipe shell steps separately validate their
  starting directory against `allowedRoots`; external backend CLIs use their own permission
  controls. Neither inherits the native agent's shell policy.
- Provider API keys stay bound to their own provider: `OPENAI_API_KEY`, `ZHIPU_API_KEY`, and
  `XAI_API_KEY` are each read only when that provider is selected, and `NATIVE_API_KEY` is the
  only provider-agnostic override.
- Media under the GitHub Pages site passes through the same provenance scan as the rest of the
  distributed media.

- Operator credentials live in the environment rather than in `~/.aidd/config.json`. The control
  panel token and the Telegram bot token are read from `AIDD_WEB_AUTH_TOKEN` and
  `AIDD_TELEGRAM_BOT_TOKEN`, the environment beats any value still on disk, and saving settings
  never writes an environment value back to the file. Provider keys keep their existing
  per-provider variables. A credential that is not in a file cannot be returned by a tool that reads
  that file, which is the only point where redaction is not already too late.
- A control panel bound to the network must have a token. The backend refuses to start with
  `web.allowRemote` set and no `web.authToken`, and if such a configuration reaches the request
  guard by another route the panel answers loopback callers only. Reverse-proxied requests always
  need the token, whichever interface the panel is bound to.
- Log redaction covers the forms a credential actually takes in a transcript: different casing,
  environment-style assignments, escaped JSON, nested objects, and a value split across streamed
  chunks. The iteration writer, WebSocket hub, log cleaner, and final JSON output share one policy,
  and structured fields are redacted at every depth.
- A `check:credential-disclosure` gate reads retained run artifacts for the shape of a tool that
  opened a credential store and got content back. It matches on shape alone and never reads, prints,
  or hashes a value. An accepted entry needs a stated reason, and the accepted list can only shrink.
- Project configuration is untrusted for credential routing. A repository cannot replace provider
  definitions, choose the operator's provider, or point Direct AI at another endpoint while
  inheriting the operator's key. Model and surface overrides still work.
- The audit name accepted at launch is checked against the catalog before any file is read, at both
  the command line and the HTTP boundary, so it cannot walk out of the catalog directory.
- Buffered provider responses are bounded while they are read and cancelled at 24,000,000 bytes,
  matching the streaming path. The outbound guard also blocks the AWS ECS and EKS credential
  addresses and bare metadata shorthand.
- Retained data has bounds. Terminal transcripts expire after 90 days within a 1 GiB cap and
  terminal execution history after 365 days, and cleanup never touches an active run. Detached
  backend logs rotate at 10 MiB during service lifetime, keep five archives, and prune archives
  older than 30 days at startup.

### Licensing and distribution

- aidd is released under FSL-1.1-ALv2 and converts to Apache-2.0 two years after publication. Every
  capability is included under the FSL terms, including scheduled fleet automation, Director
  autopilot, continuous follow-ups, Telegram, and every MCP tool.
- Releases are source-only. A tagged source release follows successful CI and publishes notes
  generated from this changelog; GitHub produces the source archives from the tag itself. There
  are no prebuilt binaries, container images, or checksum bundles, and Bun 1.4.2 or newer is the
  only runtime requirement.
- The product site is the repository's GitHub Pages site at
  [nomadicdaddy.github.io/aidd](https://nomadicdaddy.github.io/aidd/).
