# Pipeline sessions

A **pipeline session** is the durable record of one **recipe** execution. Every recipe launch creates exactly one session, including recipes with a single step. A one-shot skill uses a synthetic single-step recipe and appears as **Skill** rather than **Pipeline** in the unified [Runs](/runs) feed. Each session has a report page for reviewing its full step history. <!-- check-docs-allow: app route rendered by the panel, not a file on disk; check-docs resolves link targets against the filesystem -->

## What a session records

Status and timing
: whether the session is queued, running, completed, stopped, or failed, and how long each part took. A session that completed some steps but failed others shows **completed with failures** (a partial success with a failed-step summary) rather than a bare failure.
Outcome
: what a finished session waits for, with one sentence that says why. **Ready for your look** means its work is built and kept on a branch of its own; **Waits for a decision** means a run parked its record, or stopped to ask a person; **Nothing to build** means its runs found no work; **Done** means nothing is left. The first two are amber. **Ready for your look** changes to **Done** when the held work lands, and a parked record that no longer waits removes that reason: the session then reads **Ready for your look** if it still holds work, else **Done**. A session that stopped to ask has no record to look at and keeps the word.
Step progress
: pending and executed steps in recipe order, including hooks and nested recipe steps.
Run results
: steps that spawn a managed run link to that run in the Live Console; their reports also show run summaries, commands, commits and file changes, plus expandable console output when available.
Errors
: any step failures, surfaced inline.

## Working with sessions

- On [Runs](/runs), expand a multi-step pipeline row to see its steps, or open its **Report** <!-- check-docs-allow: app route rendered by the panel, not a file on disk; check-docs resolves link targets against the filesystem --> for the complete step history and output. Single-step sessions do not expand because their step would duplicate the session row.
- You can **stop** an active session from the Runs feed or the report.
- Sessions persist after they finish, so you can review what a recipe did long after it ran.

## Holding the work for review

Check **Hold for review** when you launch a recipe or a Director suggestion to keep its commits off the checked-out branch. Every step works on one separate branch, and the session ends with that branch waiting for someone to land it with `aidd land`. A failed step ends the session and leaves the earlier commits on the branch. Until you land it, the session's page shows what to look at, and the command that lands it. Some recipes can't be launched this way: those with shell, audit, interview or triumvirate steps or with hooks, and those that publish the work or change other projects. The checkbox is off for them and says which step is the reason.

## Looking at held work

The page of a session that holds its work starts with the points a person has to judge:

- **What is wrong** comes first: criteria the review calls not met, findings it left open, and a commit that names an AI as its co-author.
- **What only you can judge** follows, each with its question and its pictures. When the run changed other tasks, their old and new texts are one point.
- **What you can see** comes last: up to four things that are met and have a picture.

Say **Good**, or **Something is wrong** and write what. A fault asks **Fine as it is** or **Has to be fixed** instead. Press the same answer again to take it back; what you wrote is kept. **Add another point** is for anything that isn't in the list. Your answers stay in this browser, for exactly this version of the work, and aren't sent anywhere.

Everything else is in folds: what was built, what the review says, the tests, the changes to the task list, and the session's full report under **Technical details**. When the review left no list, the page asks one question: does it do what you asked? If the run waits for a decision, the page shows the question and asks for no judgment yet. While a question waits, or while the copy holds changes that weren't saved, it names no command to land the work. Once the work has landed, the page says so, with anything that is left to do.

## Starting a session

Launch a recipe manually from [Recipes](/recipes), or run a **skill** as a one-shot. <!-- check-docs-allow: app route rendered by the panel, not a file on disk; check-docs resolves link targets against the filesystem --> Scheduled tasks, Director suggestions, and project workflows such as intake can also start pipeline sessions. The Runs feed and session reports are for reviewing and stopping them, not starting them.
