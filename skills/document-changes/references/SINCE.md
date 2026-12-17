# Documenting only the work after a commit

`document-changes [app] --since <commit>` documents only the work after that commit:
`<commit>..HEAD` of the checkout it runs in, and that checkout's uncommitted changes. Use it where
the checkout also holds undocumented work that is not yours to document, such as a branch cut from a
main with unreleased merges. Everything else in the skill applies, except for these rules.

- **The commit must resolve in the target checkout and be an ancestor of its `HEAD`**
  (`git merge-base --is-ancestor <commit> HEAD` exits 0). Otherwise stop before Phase 1, change
  nothing, and say which check failed. Never fall back to the usual baseline, main or a release.
- **It replaces Phase 2's baseline** (step 4). Steps 5 and 6 use `<commit>` as the baseline.
- **It never stamps a version.** The target heading (step 10) is always `## [Unreleased]`, even
  when the branch already carries a version heading, so steps 11 to 13 are skipped. The manifest,
  `VERSION`, the README's version line, every version heading and every `shippedVersion` stay as
  they are. A record this run completes or revises takes a `Revision Unreleased` note (step 16).
  While a patch milestone is open, its entries still carry that milestone's marker (step 12).
- **It adds to what the range already wrote.** Read the range's own changelog and record changes
  first, and neither repeat an entry nor note the same revision twice.
- **The summary names it** as the reason for the `## [Unreleased]` target (step 23).
