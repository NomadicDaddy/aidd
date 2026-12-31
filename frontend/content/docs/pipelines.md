# Pipeline sessions

A **pipeline session** is the durable record of one **recipe** execution. Every recipe launch creates exactly one session, including recipes with a single step. A one-shot skill uses a synthetic single-step recipe and appears as **Skill** rather than **Pipeline** in the unified [Runs](/runs) feed. Each session has a report page for reviewing its full step history. <!-- check-docs-allow: app route rendered by the panel, not a file on disk; check-docs resolves link targets against the filesystem -->

## What a session records

Status and timing
: whether the session is queued, running, completed, stopped, or failed, and how long each part took. A session that completed some steps but failed others shows **completed with failures** (a partial success with a failed-step summary) rather than a bare failure.
Outcome
: what a finished session waits for, with one sentence that says why. **Ready for your look** means its work is built and kept on a branch of its own; **Needs your answer** means a run parked its record, or stopped to ask a person; **Nothing to build** means its runs found no work; **Done** means nothing is left. **Stopped halfway** means it failed or was stopped, and what it had built is kept. The first two and the last are amber. **Ready for your look** changes to **Done** when the held work lands, and a parked record that no longer waits removes that reason: the session then reads **Ready for your look** if it still holds work, else **Done**. A session that stopped to ask has no record to look at and keeps the word.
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

Check **Hold for review** when you launch a recipe or a Director suggestion to keep its commits off the checked-out branch. Every step works on one separate branch, and the session ends with that branch waiting for someone to land it. A failed step ends the session and leaves the earlier commits on the branch. Until then the session's page shows what to look at, and **Land it**. Some recipes can't be launched this way: those with shell, audit, interview or triumvirate steps or with hooks, and those that publish the work or change other projects. The checkbox is off for them and says which step is the reason.

## Looking at held work

The page of a session that holds its work starts with the points a person has to judge:

- **What is wrong** comes first: criteria the review calls not met, findings it left open, and a commit that names an AI as its co-author.
- **What only you can judge** follows, each with its question and its pictures. When the run changed other tasks, their old and new texts are one point.
- **What you can see** comes last: up to four things that are met and have a picture.

Say **Good**, or **Something is wrong** and write what. A fault asks **Fine as it is** or **Has to be fixed** instead. Press the same answer again to take it back; what you wrote is kept. **Add another point** is for anything that isn't in the list. Your answers stay in this browser, for exactly this version of the work, and aren't sent anywhere. When the work changes, the page starts anew and shows what you said about the version before.

Everything else is in folds: what was built, what the review says, the tests, the changes to the task list, and the session's full report under **Technical details**. When the review left no list, the page asks one question: does it do what you asked? If the run waits for a decision, the page shows the question and asks for no judgment yet. While a question waits, or while the copy holds changes that weren't saved, the work can't land. Once it has landed, the page says so, with anything that is left to do.

## Landing the work

**Land it** stands at the bottom of the page, and goes away while you have written that something is wrong. It asks once more, and names the points you haven't looked at and what the review calls not met. Then exactly the version on the page becomes part of the project on this computer, and its task is closed. Nothing is published.

The button is off, with the reason beside it, in these cases:

- **Another run is working in the project.** Only one piece of work can land at a time. The button comes back by itself when that run ends.
- **The project has changed since the work was built.** The work has to be brought up to date and tested again first.
- **The project's folder has no branch checked out.**

If something else is in the way, nothing lands and the page says what. If the work lands and its task can't be closed, the page says why and offers **Try again**, which only closes the task.

## Starting a session

Launch a recipe manually from [Recipes](/recipes), or run a **skill** as a one-shot. <!-- check-docs-allow: app route rendered by the panel, not a file on disk; check-docs resolves link targets against the filesystem --> Scheduled tasks, Director suggestions, and project workflows such as intake can also start pipeline sessions. The Runs feed and session reports are for reviewing and stopping them, not starting them.
