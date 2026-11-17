// The fast static subset (`bun run smoke:qc:fast`, also what `scripts/smokestack/hooks/pre-commit` runs):
// line-limit, the function-size ratchet, types, formatting and lint — no test suite, no builds, no
// slow project checks. The ratchet is here because a branch that passed the fast gate, both reviews
// and the full test still merged over it once (3.9.4, 857/737 against 853/736).
// This is the normal gate: run it repeatedly while fixing errors, with the focused tests for what
// changed. The full `bun run smoke:qc` is for a gate-pipeline change before merge and for a public
// release.
//
// The order is measured, not intuited. runSmokeQc runs every fast step and reports the aggregate,
// so the order does not change how long a failing run takes; it decides how soon the first
// `[FAIL]` line appears. Rank by cost ÷ P(fail) — cheap-and-flaky first, expensive-and-reliable
// last — since that is the ordering that surfaces the likeliest failure earliest, not raw cost and
// not raw failure rate.
//
// Re-mine before changing. P(fail) is a step's failing runs (logs containing `[FAIL] <step>`) over
// the runs that ran it (logs with its `[PASS]` or `[FAIL]` line), in `.aidd/iterations/*.log`. The
// denominator is per step because the ratchet ran only in the full gate until now, so counting it
// over every run would have understated how often it fails. Warm cost is the second of two
// back-to-back `bun run <step>` timings; `scripts/smoke-cache.json` records cold durations.
//
//   step                 warm cost   fails / runs   cost ÷ P(fail)   (measured 2026-11-17)
//   check:max-lines         0.5s       9 / 101            6
//   check:function-size     8.6s       2 /  11           47
//   typecheck              10.1s       8 / 105          133
//   lint (lint:fast)       11.4s       6 / 124          236
//   format:check           13.7s       3 / 110          502
//
// format:check still runs before lint. These timings come from a fresh branch worktree, where
// prettier's cache was only two runs old. main's own fast runs in the same logs time format:check
// at about 6.5s, which puts it level with lint (about 240). Moving them needs a measurement on
// main's checkout that separates the two, not this one.
//
// The 2026-07-21 measurement, over all 666 runs rather than per step: check:max-lines 0.14s 28
// fails, typecheck 2.67s 28, format:check 2.88s 21, lint 9.91s 23.
//
// leak-guard is not part of this subset: it scans the staged index diff (runtime state), so it is
// uncacheable-by-design and the hook keeps it as a direct call ahead of `smoke:qc:fast`.
export const FAST_QC_STEP_NAMES = [
	'check:max-lines',
	'check:function-size',
	'typecheck',
	'format:check',
	'lint',
] as const;
