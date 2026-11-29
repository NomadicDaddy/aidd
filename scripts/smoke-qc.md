# smoke:qc runbook

The quality gate. `bun run smoke:qc` runs every step below in order and reports all failures;
`bun run smoke:qc:fast` runs the five-step static subset that `scripts/smokestack/hooks/pre-commit`
uses.

**The step lists on this page are generated.** They come from `scripts/lib/smoke-qc/steps.ts`, which
is the registry the runner actually executes. Edit that file, then run `bun run smoke:docs` and
commit the result; `bun run check:smoke-docs` fails the gate when the two disagree. Everything
outside the numbered lists is hand-written and is left alone by the generator.

## Full gate (`bun run smoke:qc`)

Ordered by ascending expected time-to-first-failure, so a doomed tree fails as early as it can:
sub-second checks first, then format/typecheck/lint, then the test suite, and last the frontend
build, the three steps that read its output, the leak-guard, credential-disclosure and shared-core
checks, and the analysis build. Results are cached per step in `scripts/smoke-cache.json`
against a hash of that step's declared inputs, so an unchanged step is skipped rather than rerun.
Steps whose inputs are outside this repository (`check:shared-core`) or are runtime state
(`check-application` and selected audit/database checks) are uncacheable and always run.
`check:leak-guard` caches its deterministic self-test against its script and hook inputs. The
pre-commit hook separately runs the real staged-index leak guard on every commit.

A full run can exceed ten minutes; ten minutes is a practical starting allowance, not a guaranteed
completion time. Use an asynchronous command/session handle when the agent tool has a shorter
foreground limit, and poll that same process until it exits. Do not launch a second QC or test run
in the checkout while the first is active. Preserve its output and exit status. If the process was
actually terminated, rerun the same command: completed unchanged steps resume through the normal
cache. A timeout or an unfinished session is not a pass, and deleting the cache only repeats work.

### Wall time

The cold gate measured 656.2 seconds on 2026-09-06, with `test:coverage` taking 507.95 seconds
(77.4%). Across 1,101 recorded suite runs, test duration was p50 328.7 seconds, p90 431.7 seconds,
and at most 670.6 seconds. A ten-minute agent tool timeout is therefore insufficient for a cold
run. Each completed step writes its pass to `scripts/smoke-cache.json`, so invoking
`bun run smoke:qc` again after a tool timeout resumes through the normal cache. Only the smoke:qc
runner records a pass: running `bun run test:coverage` on its own completes the suite without
caching it, so the next `smoke:qc` runs it again. `bun run qc:status` shows the current per-step
durations.

Steps (in order):

1. `bun run check:max-lines`
    - Source modules warn at 290 lines and fail above the 300-line modularity ceiling.
2. `bun run check:function-size`
    - No change adds functions over complexity 7 or over 40 lines beyond the committed baseline.
3. `bun run check:script-targets`
    - Every package.json script resolves to a real file and a defined task.
4. `bun run check:smoke-docs`
    - scripts/smoke-qc.md describes the steps this registry actually declares.
5. `bun run check:fresh-release`
    - A fresh release presents parseable, append-safe artifacts (DATA-003).
6. `bun run check:web-db-integrity`
    - Every project reference a run or pipeline row carries resolves (DATA-007).
7. `bun run check:env-spread`
    - Child processes receive only the environment they need (SEC-002).
8. `bun run check:git-window-hide`
    - Direct Git subprocesses hide their Windows console window (SEC-006).
9. `bun run check:docs`
    - Every internal Markdown link resolves to a file that exists.
10. `bun run check:destructive-confirmation`
    - Every destructive frontend action is confirmed before dispatch (WEB-007).
11. `bun run check:backend-cli-boundary`
    - aidd-backend never imports aidd-cli, which would close a cycle (QUAL-004).
12. `bun run check:no-inline-references`
    - Drizzle foreign keys are declared as named constraints (DATA-008).
13. `bun run check:schema-parity`
    - The migrations produce the database the Drizzle schema declares (DATA-006).
14. `bun run check:feature-integration`
    - Every route plugin and page is registered somewhere (QUAL-004).
15. `bun run check:artifact-parity`
    - artifacts.md is the whole .aidd catalog and scaffolding/.gitignore its projection.
16. `bun run check:hook-parity`
    - scripts/smokestack/hooks holds every file ensureHistoryGuard installs into a project.
17. `bun run check:scaffold`
    - The fresh-project scaffold matches its owners and passes its own quality gate.
18. `bun run check:audit-artifact-hygiene`
    - Audit findings stay distinct, well-formed, and never future-dated (BEH-004).
19. `bun run check:audit-profile-mapping`
    - The audit profile mapping parses and every audit it names exists.
20. `bun run check-application`
    - Databases and runtime state live in the repository-root data/ tree (DATA-001).
21. `bun run check-deps`
    - Workspaces agree on each shared dependency and the lockfile parses (QUAL-003).
22. `bun run check:dead-code`
    - knip finds no unused files, exports, or dependencies.
23. `bun run self-contained`
    - Every path a standalone checkout needs is present, with no sibling-tree references.
24. `bun run check:licenses`
    - Every package in the resolved closure has a recognized license and a notice.
25. `bun run prompt:snapshot:check`
    - The committed prompt snapshots match what the prompt sources compile to.
26. `bun run typecheck`
    - The root and frontend TypeScript projects compile with no errors.
27. `bun run format:check`
    - Prettier reports no formatting drift.
28. `bun run lint`
    - Every workspace passes ESLint, uncached so the type-aware rules are authoritative.
29. `bun run test:gate-conventions`
    - The gate rule library still fails a deliberately non-conforming fixture.
30. `bun run test:api-types`
    - The API parity gate rejects enum, optionality, field, and inventory drift.
31. `bun run test:audit-evals`
    - The audit eval gate rejects missed defects and false-positive decoys.
32. `bun run test:media-provenance`
    - The media provenance gate rejects a deliberately marked binary fixture.
33. `bun run test:credential-disclosure`
    - The credential-disclosure gate fires on a disclosed read and stays quiet on a refused one.
34. `bun run check:gates-wired`
    - Every test:* script is run by a smoke:qc step, or excused by name with a reason.
35. `bun run check:gate-conventions`
    - Every gate follows the conventions in scripts/smokestack/docs/gate-conventions.md.
36. `bun run check:api-types`
    - Independent Director API request and response types match the backend.
37. `bun run check:audit-evals`
    - Audit definitions retain a current above-floor planted-defect attestation.
38. `bun run test:coverage`
    - The bun:test suite passes and coverage stays above its thresholds.
39. `bun run build:frontend`
    - The Vite production build of the web surface succeeds.
40. `bun run check:media-provenance`
    - Distributed raster media contains no C2PA or JUMBF provenance markers.
41. `bun run verify-minification`
    - Frontend assets are minified and the bundle stays inside its byte budget.
42. `bun run check:critical-path`
    - The first load keeps its preloaded-chunk shape, not only its byte total (WEB-001).
43. `bun run check:leak-guard`
    - The commit-time leak guard still blocks every secret shape it claims to.
44. `bun run check:credential-disclosure`
    - No retained artifact records a credential-bearing read that returned content.
45. `bun run check:shared-core`
    - This tree's delivered files match its smokestack.lock; it says nothing about other repositories.
46. `bun run build:analyze`
    - Per-module bundle composition is regenerated and attributable to this revision (WEB-001).

## Fast gate (`bun run smoke:qc:fast`)

The inner-loop gate: line limit, the function-size ratchet, types, formatting and lint. No test
suite, no builds, no project checks. It's the normal gate: run it repeatedly while fixing errors,
with the focused tests for what changed. The full gate is for a gate-pipeline change before merge
and for a public release. The ratchet is here because it once ran only in the full gate, and a
branch that passed this gate, both reviews and the full test still merged over it.

Its order is measured rather than intuited (cost ÷ P(fail), with the numbers recorded in
`scripts/lib/smoke-qc/fast-subset.ts`). It happens to keep the five steps in the same relative
order as the full gate. `lint` is
replaced here by `lint:fast`, which uses ESLint's `--cache`; the replacement records under its own
cache key so a fast pass can never satisfy the full gate's uncached `lint`.

The leak guard is deliberately absent: it scans the staged index diff, which is runtime state, so
`scripts/smokestack/hooks/pre-commit` calls it directly ahead of this gate rather than through it.

Steps (in order):

1. `bun run check:max-lines`
    - Source modules warn at 290 lines and fail above the 300-line modularity ceiling.
2. `bun run check:function-size`
    - No change adds functions over complexity 7 or over 40 lines beyond the committed baseline.
3. `bun run typecheck`
    - The root and frontend TypeScript projects compile with no errors.
4. `bun run format:check`
    - Prettier reports no formatting drift.
5. `bun run lint:fast`
    - Every workspace passes ESLint, with the cache the inner loop wants.
