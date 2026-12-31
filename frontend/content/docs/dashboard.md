# Dashboard

The Dashboard is your fleet-level status view. It summarizes what's happening across discovered projects so you can spot what needs attention without opening each one. Archived projects whose names end in `.old` are excluded.

## Fleet metrics

A group of four linked tiles appears across the top:

Suggestions
: pending Director actions you haven't acted on yet.
Priority Health
: the share of tracked features passing across the fleet, as a percentage with a health band and the passing/total count behind it.
Active Runs
: runs that are running or queued, with a "running · queued" split when any are queued.
Projects
: how many projects were discovered, split into healthy and need-attention counts.

Each tile opens its corresponding Director, Projects, or Runs page.

## Cards

Below the metrics:

Waiting Approval
: up to six Director suggestions, parked features (`waiting_approval`, `blocked` and `awaiting_acceptance`, each with what it waits on), and user-blocked runs. Suggestions are shown first and project-scoped suggestions can be approved or dismissed here. Fleet-wide suggestions must be handled on the Director page.
Director Queue
: up to four pending suggestions queued behind those already shown in Waiting Approval.
Feature Queue
: up to six of the highest-priority open features across the fleet, ordered by priority number and then project name.
Active Runs
: up to four running or queued runs, running first, with their source, mode, execution identity, start time, heartbeat health, and current activity. A pulsing green dot means the heartbeat is live; amber means no recent heartbeat, red means stalled, and a neutral indicator means the run is still starting.
Feature Summary
: per-application and fleet totals for audit, remediation, feature, pending, completed, and total records.
Feature Status
: up to six feature records at a time, filterable by pending/completed state and by feature, remediation, or audit category.
Project Health
: up to six projects with priority health, artifact health, milestone progress, feature pass counts, and configured frontend/backend port status.
Fleet Maturity
: up to six projects, those with a gap first and then by name, with their evidence coverage (covered of applicable), first gap, and next artifact. The header counts projects by state: with gaps, complete, and unavailable. Its ring and coverage chip show the same figure as the project page, green only when every applicable item is fresh, as with Fully matured on the project. Coverage counts against each project's own profile, so it doesn't rank projects against each other.
Recent Activity
: recent runs and iterations across the fleet, with status, source, execution identity, duration, and a summary when recorded.
Recent Sessions
: finished pipeline sessions, each with what it came to and a sentence that says why. All that wait for you stand first, however old. When they are fewer than five, the newest others fill the rows up to five. **Ready for your look** has built work that is kept apart until it lands; **Look at it** opens what to judge. **Stopped halfway** has work from a run that failed or was stopped. A session that holds work goes by the title of its task. **Needs your answer** has a run that parked its record or stopped to ask a person. Once the work has landed and no parked record waits anymore, the session counts as one of the others. A question it stopped to ask keeps it among the first for 14 days.

The card layout starts locked. Unlock it from the page header to reorder cards, switch a card between half and full width, or resize its height. Lock it again when you're finished. Your order and sizes are saved in this browser.

While a Director cycle is running, a banner shows its current stage, elapsed time, start time, and a link to the Director page.

## Tips

- Use each card's header link to open the full Director, Projects, or Runs view. Feature Queue and Feature Status rows also link to the relevant project's Features tab.
- Expand the freshness readout in the page header to check the Projects, Runs, pipeline-session, fleet-summary, Suggestions, and Director-cycle sources separately. Refresh refetches all six sources without reloading the page.
