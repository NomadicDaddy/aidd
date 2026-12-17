# Documenting only the work after a commit

`document-changes [app] --since <commit>` documents only the work after that commit:
`<commit>..HEAD` of the checkout it runs in, and that checkout's uncommitted changes. Use it where
the checkout also holds undocumented work that is not yours to document, such as a branch cut from a
main with unreleased merges. The rest of the skill applies, with these changes.

## Before Phase 1

Check these in order, and stop at the first that fails, having written nothing. Phase 1 can create
a changelog, so neither check may wait for Phase 2.

1. **The commit resolves in the target checkout and is an ancestor of its `HEAD`**
   (`git merge-base --is-ancestor <commit> HEAD` exits 0). Otherwise stop and say which check
   failed. Never fall back to the usual baseline, main or a release.
2. **There is something to document.** When `git log <commit>..HEAD` lists no commits and
   `git status --short` prints nothing, report "Nothing to document since <commit>" and stop.

## In the phases

- **Phase 2:** `<commit>` is the baseline (step 4), and steps 5 and 6 use it.
- **Phase 4:** the target heading is always `## [Unreleased]`, even when the branch already carries
  a version heading. Steps 11 to 13 are skipped, except step 12's open-patch check, which decides
  only whether each entry carries the `(vX.Y.Z)` marker. With `--since` the run never stamps,
  withdraws a stamp, or finishes a patch milestone. When this range would finish one, its entries
  go under `## [Unreleased]` without the marker, and the summary says the milestone is ready to
  stamp.
- **No version changes.** The manifest, `VERSION`, the README's version line, every version heading
  and every `shippedVersion` stay as they are. A record this run completes or revises takes a
  `Revision Unreleased` note (step 16).
- **It adds to what the range already wrote.** Read the range's own changelog and record changes
  first, and neither repeat an entry nor note the same revision twice.
- **The summary** names `--since <commit>` as the reason for the `## [Unreleased]` target (step 23).
