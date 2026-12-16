---
name: catalog-usage
description: "Inventory aidd's bundled recipes and skills against their references, and write a report that marks each one keep or document-as-specialist. Use to find specialist and unreferenced catalog items; it retires nothing."
metadata:
    aidd-category: metadata
---

# Catalog Usage

Report which of aidd's bundled recipes and skills are used, referenced, specialist, or idle. The
report is the whole output: this skill deletes, renames and disables no catalog entry, and it does
not invent a use for an idle one.

Launch coverage is not proven yet: the panel can't yet show that its launch history is complete
for a window. So the report reads no panel telemetry, every launch count and last invoked reads
`unknown`, and no item is marked `candidate-for-retirement`. The report's header says so.

## Usage

```
catalog-usage
```

It takes no options.

## Instructions

1. Run the script from the aidd checkout. The panel does not need to be running:

    ```bash
    bun <aidd-root>/skills/catalog-usage/scripts/catalog-usage.ts
    ```

    It prints the report's path, `<aidd-root>/.aidd/reports/catalog-usage-YYYY-MM-DD.md`.

2. Read the report and give the user its header, every `document-as-specialist` row, and every
   unreferenced item, each with its reason. Do not act on a row: retiring or documenting an
   item is a separate decision for the owner.

## What the script reads

Every column comes from a source, never from an item's name:

- **Recipes:** `recipes/*.json` skill steps (`skillId`) and recipe-ref steps (`recipeName`), and
  the system recipes.
- **Director:** the recipes its priority builders suggest, plus the feature coverage audit.
- **Lists:** `MATURITY_SKILL_IDS`, the guideline library, and other skills' `aidd-contracts`.
  `RECIPE_SKILL_IDS` is compared against the recipe steps, and any mismatch is a warning.
- **Categories:** each skill's `aidd-category`, through the catalog loader.
- **Docs:** backticked mentions under `docs/` and `frontend/content/docs/`, except the changelog
  and the recipe catalog page, which list everything.

## The columns

- **Referenced:** yes, naming each recipe, maturity, Director, system, contract or
  guideline-library source. A docs mention alone is not a reference.
- **Panel launches** and **Last invoked:** `unknown` until launch coverage is proven.
- **Specialist:** yes when the only references are exactly one recipe, or docs alone.
- **Disposition:** `keep` or `document-as-specialist`, with a one-line reason. An unreferenced
  item is kept, because retirement needs a known zero of launches in a covered window, and no
  window is covered yet.
