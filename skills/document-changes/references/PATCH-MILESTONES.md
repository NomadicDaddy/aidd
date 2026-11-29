# Patch milestones

The rules `document-changes` Phase 4 applies when a milestone is a patch milestone `vX.Y.Z` (R5,
Phillip #60620, #60625 and Yes #60672). Read this whenever `.aidd/roadmap.json` has a milestone
named `vX.Y.Z` with `Z` above 0, or the branch carries a stamp while one is open.

## A branch stamped while a patch milestone is open (step 10)

**Not when a patch milestone `vA.B.Z` was open before this merge** (step 12). A branch stamped
before it opened never keeps its separate version. While members remain after this merge,
the stamp is withdrawn: its entries go back under `## [Unreleased]` with the `(vA.B.Z)`
marker, the manifest, `VERSION` and README line return to main's version, and each record the
branch stamped returns to the `shippedVersion` it had before (none, for one it first delivered),
with a `Revision Unreleased` note. When this
merge finishes the milestone, the branch's heading becomes exactly `## [A.B.Z]` instead, and
the finishing merge consolidates under it (step 13); the version files take `A.B.Z`.

## The member set and the open milestone (step 12)

- A patch milestone `vX.Y.Z` groups several features into one release bump, so it stamps once
  (R5, Phillip #60620 and #60625). Its **member set** is every record mapped to it whose status
  is not `deferred`: a deferred record does not hold a milestone open (R24), and a record moved
  to a later milestone is no longer mapped to it. A merge after which some member is still
  unfinished targets `## [Unreleased]`, even when it changes shipped behaviour, and each of its
  entries ends with the marker `(vX.Y.Z)` so the finishing merge can find it. The merge after
  which every member is completed is the finishing merge, and takes exactly `X.Y.Z` (step 13).
  When `X.Y.Z` is not above the current version, it does not map cleanly: Phase 4 step 12's fallback applies, so the target is `## [Unreleased]` and the mismatch goes to the lead.
- **While a patch milestone is open, every shipped merge waits for it** (R5, Phillip Yes
  #60672). A patch milestone `vA.B.Z` is open for a merge when the current version is
  `A.B.C` with `C` below `Z` and some member is still unfinished after this merge. The merge
  that leaves no member unfinished is the finishing merge, not one made while it is open.
  Every merge that changes shipped behaviour in that time, fixes and records of other milestones
  included, targets `## [Unreleased]` with the `(vA.B.Z)` marker, and the records it completes
  or revises join the stamp. It does not finish the milestone; only its members do. The
  finishing merge stamps and notes them as it does members (step 13).

## Walkthrough

**Walkthrough: a patch milestone.** The app is at 1.2.4. Milestone `v1.2.5` holds `fix-a`,
`fix-b` and `idea-c`, and `idea-c` is deferred, so the member set is `fix-a` and `fix-b`. The
merge that completes `fix-a` targets `[Unreleased]`: its Fixed entry ends `(v1.2.5)`, and
`fix-a` gets `Revision Unreleased` with no `shippedVersion`. A docs-only merge in between adds
an unmarked entry, which stays under `[Unreleased]`. Then an unrelated fix to `old-record`
(milestone v1.1) merges: v1.2.5 is open, so its entry is marked `(v1.2.5)` too, and it does not
take 1.2.5 on its own. The merge that completes `fix-b` is the finishing merge. A new
`## [1.2.5]` heading takes `fix-b`'s entries and every `(v1.2.5)` entry moved out of
`[Unreleased]`, with the markers removed. The docs entry stays under `[Unreleased]`. `fix-a` and
`fix-b` were first delivered in this window, so they take `shippedVersion` 1.2.5. `old-record`,
completed long before and only revised here, keeps its `shippedVersion` (or, if it never had one,
still has none). All three get the `Revision 1.2.5` note. `idea-c` is untouched.

## The finishing merge (step 13)

**A patch milestone's finishing merge** writes a new `## [X.Y.Z] - YYYY-MM-DD` heading. It holds
this merge's entries plus every `[Unreleased]` entry marked `(vX.Y.Z)`, moved out with the
marker removed. Unmarked `[Unreleased]` entries stay where they are. It stamps and notes more than
this merge's records (step 16), and `shippedVersion` is only ever a first delivery (Steward
#73604):

- **The release note goes on every included record:** every member, and every record this merge
  or a marked merge completed or revised, appends
  `Revision X.Y.Z (<YYYY-MM-DD>): released in patch milestone vX.Y.Z.` The earlier
  `Revision Unreleased` note stays as written.
- **`shippedVersion` `X.Y.Z` goes only on first deliveries:** a record whose completion was this
  merge's or a marked merge's. A record completed before this milestone's window keeps the
  `shippedVersion` it has, and one that has none keeps none. Missing history is not a first
  delivery, so never stamp a long-completed record because its field is empty.
- **A branch stamped before it finishes the milestone** (the case above): a `shippedVersion` that
  branch gave a record it first delivers was provisional, so it becomes `X.Y.Z`. A
  `shippedVersion` the record already had before the branch stays as it is.
