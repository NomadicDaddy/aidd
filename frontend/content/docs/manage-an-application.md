# Manage an application with aidd

This guide follows a small team inventory app from an idea through its first release and a follow-up fix. If you already have a codebase, start with the import instructions and join the same milestone workflow.

## Start with a blueprint

Write down who will use the app, what they need to do, and what the first release must prove. For the inventory app, the first milestone might let a staff member record stock and another staff member find the current count. Agree on those journeys before asking an agent to build them.

- **New app.** In Projects, choose **New Project** and leave **Stop before implementation** enabled. The creation flow or the `new-app-from-idea` recipe can produce a reviewed blueprint and roadmap before coding begins.
- **Existing app.** Choose **Import Existing** and run project intake. Read `.aidd/reports/intake.md`, verify the inferred assurance profile, and review which proposed records describe current behavior and which describe new work. Intake parks open generated records for approval. Move selected work into the backlog after reviewing it.

Before coding, inspect the project spec, the active milestone in `.aidd/roadmap.json`, and its feature records. Each feature should name an observable result. For the inventory app, check that the acceptance criteria cover recording and reading a count, and that the first milestone contains the work those checks need.

## Build and verify a milestone

In **Runs**, select the project and launch a coding run. Use the project’s **Milestones**, **Features** and **Runs** tabs to see what was eligible, what ran, and what remains blocked. The coding workflow sequences eligible work within the active milestone and respects feature dependencies. To fold milestones together, select them on the **Milestones** tab, choose the milestone to merge into, and review the preview of what moves before applying it. A merge is refused while a run is active or another process holds the project’s checkout. It is also refused on a volume aidd cannot prove is local, which includes every macOS volume; the preview still works there.

Review the diff, the tests or other acceptance evidence, and the resulting feature record before accepting each change. For the inventory app, exercise the stock-entry and lookup journey and check that the recorded result agrees with what the app shows. If a required check could not run, leave that requirement open and record what would unblock it. Use the project’s assurance profile to choose applicable audits, then triage findings into fixes or explicit decisions.

## Prepare a release candidate

Choose the exact commit and version you intend to release. Check that the tree is clean, that the project’s release gates passed on that revision, and that the change summary, unresolved findings, and delivery and recovery instructions apply to the same candidate. Record the decision to proceed before running any step that publishes or deploys.

Use the project’s normal review and release procedure. The `ship-changes` recipe validates changes and opens a pull request. For a hosted app, the `deploy` recipe validates the build and tests, runs the Deployment audit, and rechecks that the working tree is clean before invoking the project’s deploy command. It does not check that HEAD is the commit you approved. Before deployment, the project release procedure or deploy command must verify that HEAD still matches the approved commit. If validation changes HEAD, stop and obtain approval for the new revision before deploying. The recipe polls a health URL if you supply one, then attempts a local `deploy-…` tag. The tag step requires a clean tree, and the optional local deploy tag records the clean HEAD at the tagging step. Review the individual step results because the recipe can continue past an audit or tag failure. Use the project’s release procedure for any versioned tag or publication it requires.

## Verify what users received

For a hosted app, confirm which revision is serving and exercise an important journey on the deployed site. For a distributed app, download the published artifact, check its identity, and install or start it using the user-facing instructions. For the inventory app, record a test item in the authorized environment and verify that the count is readable after reloading.

Record the intended version, the revision or artifact observed, the verification results, and the recovery path. The maturity panel helps locate missing project artifacts. Verify the release itself using the published artifact or served revision.

## Feed the next fix back into the backlog

If a user reports that an edited count appears stale, capture the version, steps, expected result, and observed result. Record whether you reproduced it. File a feature or bug record with an acceptance check, place it in the appropriate milestone, and repeat the verify and release steps for the fix.
