---
name: catalog-usage
description: "Inventory aidd's bundled recipes and skills against panel telemetry and their references, and write a report that marks each one keep, document-as-specialist, or candidate-for-retirement. Use to find idle catalog items; it retires nothing."
metadata:
    aidd-category: metadata
---

# Catalog Usage

Report which of aidd's bundled recipes and skills are used, referenced, specialist, or idle. The
report is the whole output: this skill deletes, renames and disables no catalog entry, and it does
not invent a use for an idle one.

## Usage

```
catalog-usage [--days <n>]
```

- `--days <n>`: the launch window, in whole days. Default 90.

## Instructions

1. Run the script from the aidd checkout. The panel should be running, so telemetry can be read;
   if it is not, the report is still written with every telemetry column `unknown`:

    ```bash
    bun <aidd-root>/skills/catalog-usage/scripts/catalog-usage.ts --days 90
    ```

    It prints the report's path, `<aidd-root>/.aidd/reports/catalog-usage-YYYY-MM-DD.md`.

2. Read the report and give the user its header and every `candidate-for-retirement` and
   `document-as-specialist` row with its reason. Do not act on a row: retiring or documenting an
   item is a separate decision for the owner.

## What the script reads

Every column comes from a source, never from an item's name:

- **Panel telemetry:** `GET /api/v1/telemetry/resources`, once for the window and once for all
  retained history. Its `coveredSince` and `windowStart` decide whether the window's counts are
  complete.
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
- **Panel launches:** launches in the window, or `unknown` when the window is not fully covered.
  It counts what the panel recorded. Use inside a run or directly in an agent session is never
  recorded.
- **Last invoked:** the newest recorded launch, or `unknown`. `never` is not reported, because no
  source proves when an id first became launchable.
- **Specialist:** yes when the only references are exactly one recipe, or docs alone.
- **Disposition:** `keep`, `document-as-specialist`, or `candidate-for-retirement`, with a
  one-line reason. Retirement needs an unreferenced item with a known zero in a covered window.
