---
name: look-list
description: 'List what a person has to look at in work that a session holds for review: which criteria are met, which only a person can judge, what is still open, and the pictures and logs that show it. Read-only. Use as the last step of a recipe that holds its work.'
metadata:
    aidd-category: runtime
---

# Look List

Read finished work that is held for review, and list what a person has to look at before it lands.
The person sees your list as a page: each thing to judge with its picture beside it. They didn't
follow the work and don't read code.

## Usage

```
look-list
```

It takes no arguments. aidd names the held commits and the records under "The held work", and checks
and saves the list.

## Inputs

- The held commits, and the diff they make together.
- The record of each finished task: `.aidd/features/<id>/feature.json`, above all its `spec`.
- The reports of this session's reviews under `.aidd/reports/`, and what was repaired after them.
- The evidence under `.aidd/reports/evidence/`: pictures and logs.

## Workflow

1. Read each record's criteria, then the whole diff.
2. Decide every criterion from what you can see now, not from what a report or a commit message
   claims:
    - `met`: the code, a test that ran, or a picture shows it. A test that exists but has no log of a
      run doesn't show it.
    - `not-met`: it is missing, wrong, or nothing shows it. Say which, in one sentence.
    - `person`: it depends on taste, on wording, on a decision, or on something only a person can
      try. Never use it for something you could have checked.
3. For each `person` criterion, write the question they answer by looking, and add the pictures
   that show it. One question asks one thing: "Is it clear which file is the copy?", not "Is the UI
   good?".
4. Go through the findings of this session's reviews. Look at each one again in the final code:
   `fixed` when it is gone, `open` when it isn't. A fault you find yourself is `open`.
5. Open every picture you name. Leave out one that is outdated, or that shows something else.
6. Look for changes to records that were there before: in `.aidd/features/` a changed criterion or
   priority, in `.aidd/roadmap.json` a record moved to another milestone. Each goes into
   `recordChanges` with its old and new text.
7. Write the verdict: one sentence that says whether the work does what was asked, and the most
   important thing that is missing.

## Words

Write for someone who uses the app. Name what they see and can do. Leave out file names, branches,
commits, and words from the code, except in a finding that can't be told without them. A title has a
few words; a reason or a question is one sentence.

## Output

The list, in the form the result contract gives. Never call something met to make the list look
better: a gap that is named costs a minute, and one that is hidden lands.
