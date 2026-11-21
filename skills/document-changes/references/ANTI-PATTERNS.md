# Anti-patterns to avoid

| Anti-Pattern                                   | Correct Approach                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| Pasting commit subjects / diffs into changelog | Rewrite as concise, user-facing natural language                        |
| `feature-YYYYMMDD-slug` IDs for new base work  | Clean descriptive slug; directory name equals `id`                      |
| Choosing a version by the size of the change   | The milestone sets it: first merge `X.Y.0`, then `+1` per merge         |
| Stamping a merge that ships no behaviour       | Docs, tests and records stay under `## [Unreleased]`                    |
| Bumping twice before one merge                 | One version per merge; later runs add to that heading                   |
| Forcing a version that does not fit            | Stamp nothing and report the mismatch to the lead and Steward           |
| Creating a manifest for a project without one  | Version by changelog header / git tag; never introduce a version file   |
| `git stash` to "clean" the tree                | The dirty tree is the input; never stash, reset, or discard             |
| Generic "updated" revision notes               | Specific: what behavior/area changed in this revision                   |
| New `feature.json` with no roadmap entry       | Add it to `.aidd/roadmap.json` too (create the roadmap if absent)       |
| `git commit <paths>` for a staged bundle       | Stage the bundle, then `git commit` with no paths                       |
| Tagging or pushing from this skill             | Commit bundles only; push and tag happen only inside a release Yes (R9) |
| Inventing a new changelog format               | Match the detected file's existing format exactly                       |
| Documenting refactors/tests as user features   | Exclude from changelog; note in feature.json only if material           |
