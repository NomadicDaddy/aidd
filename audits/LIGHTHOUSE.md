---
title: 'Lighthouse Report Processing with Business Context'
last_updated: '2026-12-26'
version: '2.4'
category: 'Performance'
priority: 'Medium'
estimated_time: '1-2 hours'
frequency: 'Monthly'
lifecycle: 'post-release'
---

# Lighthouse Report Processing with Business Context

## Executive Summary

This audit converts real Lighthouse JSON and Spernakit crawltest Web Vitals artifacts into
business-context performance guidance. It must not score, pass, or recommend remediation without
parsing at least one real measurement artifact. If artifacts cannot be acquired, the audit cannot
be performed: the only valid result declares it unavailable (`auditStatus: "unavailable"`), with
a concise record of what was attempted as its `unavailableReason`.

## Table of Contents

1. [Executive Summary](#executive-summary)
2. [Core Objective with Business Impact](#core-objective-with-business-impact)
3. [Input Requirements](#input-requirements)
4. [Pre-Audit Setup](#pre-audit-setup)
5. [Processing Workflow](#processing-workflow)
6. [Example of AI Output](#example-of-ai-output)
7. [Audit Checklist](#audit-checklist)
8. [Report Template](#report-template)
9. [Deliverables](#deliverables)

## Core Objective with Business Impact

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.
>
> **Scope Boundary**: This audit is specifically for **processing Lighthouse JSON report output** into business-context narratives. General performance patterns, Core Web Vitals thresholds, and optimization decision trees live in [PERFORMANCE.md](./PERFORMANCE.md). Do not duplicate optimization guidance here.

Your primary goal is to transform raw Lighthouse JSON data (Lighthouse v11+) into a clear, concise, and actionable performance analysis that directly connects technical metrics to business outcomes. Record the actual `lighthouseVersion` from each artifact instead of assuming a current major line. You will compare desktop and mobile reports for the same URL to highlight platform-specific issues and guide optimization efforts with clear ROI justification.

**Business Context**: Derive it from the target, do not assume it. Read the project profile (`.aidd/project-profile.json`: deployment, exposure, bucket) and the deployment configuration, and state at the top of the report which of these the target is:

- **Public site on an edge or CDN** (a static or server-rendered site reachable by anyone). Search visibility, first-visit load on a cold cache and edge caching are the point. SEO and caching findings carry full weight.
- **Self-hosted or internal application** (signed-in users on a network the operator controls). Interactivity and perceived quality matter most; hosting cost is bandwidth and CPU on the operator's own machine; SEO is usually irrelevant and CDN advice usually does not apply.
- **Local tool** (served on loopback to one person). Only interactivity and bundle weight are meaningful.

In every case performance affects:

- **User satisfaction and retention**: Slow pages erode trust
- **Conversion/activation**: First-run experience determines whether a user continues
- **Perceived quality**: Slow tools and slow sites get replaced

**Stakeholder Value**:

- **Product owner**: Priorities for technical debt and optimization work
- **Engineering**: Clear, measurable targets tied to user experience
- **Operations / self-hosters**: Predictable resource consumption

> **Note on public-web metrics**: Industry statistics (e.g., "100ms delay costs 1% of sales") apply to consumer e-commerce. Use them only when the target is actually deployed publicly with conversion funnels.

## Input Requirements

To begin, you must receive Lighthouse JSON for the URL under review. Acceptable sources:

1. **Lighthouse CLI** (`bunx lighthouse <url> --output=json --output-path=report.json`), v11+.
2. **Chrome DevTools "Lighthouse" panel**: Save as JSON.
3. **PageSpeed Insights API**: `lighthouseResult` envelope.

Each URL should be captured twice:

1. **Mobile Report:** `configSettings.formFactor === 'mobile'` (simulated throttling).
2. **Desktop Report:** `configSettings.formFactor === 'desktop'`.

The user should provide this data, clearly identifying which is which. You should also have the context of the URL that was tested: `requestedUrl` is what was asked for and `finalDisplayedUrl` is the page that was on screen at the end.

**Lab scores vary between runs.** One run per profile is enough to find problems. Before you claim a regression, an improvement or a missed target by a small margin, take the median of five runs per profile on an otherwise idle machine, and say how many runs a number rests on.

### Spernakit-Specific Input: crawltest Web Vitals

Spernakit applications also emit **field-mode-style** Web Vitals via `bun run crawltest` (see `scripts/crawltest.ts` and `scripts/crawltest-analyze.ts`). The crawler uses the `web-vitals` library in-page (read the installed version from the manifest) and writes results to `logs/crawltest.json`.

- **Use crawltest data** to identify pages that regress across multiple routes or build runs.
- **Use Lighthouse data** for a deep, single-page diagnostic with opportunity/diagnostic breakdowns.
- **Known measurement artifact**: Prior to 2026-04-05, crawler interactions could inflate LCP/FCP ratings because `reportAllChanges: true` was applied to all metrics. The current configuration uses `reportAllChanges: true` **only** for CLS and INP (cumulative metrics) and default behavior for LCP/FCP, and only in a development build; a production build (`crawltest:preview`) reports final values. When comparing trends across reports, note the measurement-configuration date.

## Pre-Audit Setup

This audit processes Lighthouse JSON. When no JSON is handed over (the common case in automated/non-interactive execution), you must acquire artifacts yourself before Step 1. Follow this acquisition path in order, and obey the data-availability rule below.

### Artifact Acquisition

1. **Detect a running instance vs. start a preview server.** Check whether the application is already serving (e.g., the project's configured preview/dev port is reachable). If it is, first check which build it serves: a page whose HTML contains `/@vite/client` (or another development client) is a development server. Its unminified modules, request count and blocking time say nothing about what users receive, so use it for accessibility findings only and measure performance on a production build. If nothing suitable is running, build and start a detached preview server (`bun run build` then serve the built output), capturing the local URL and port. Always shut down any server you started once artifacts are captured.
2. **Run Lighthouse for both form factors** against the local URL:

    ```bash
    bunx lighthouse <url> --output=json --output-path=lighthouse-mobile.json --form-factor=mobile --screenEmulation.mobile --chrome-flags="--headless=new"
    bunx lighthouse <url> --output=json --output-path=lighthouse-desktop.json --preset=desktop --chrome-flags="--headless=new"
    ```

    Requires a Chrome/Chromium binary available to Lighthouse and, for Lighthouse 13, Node 22.19 or later. Write the JSON outside the repository or to an ignored path. Run the two captures one after the other: two at once slow each other down and spoil both.

    **Pages behind a sign-in.** Without a session, every protected URL ends on the login page and Lighthouse measures that. Compare `requestedUrl` with `finalDisplayedUrl`, and name the page that was really measured. To measure a signed-in page, use a disposable account and the DevTools panel in a signed-in browser, or pass the session with `--extra-headers`. Older releases (12.x and 13.6 among them) write those header values into the JSON under `configSettings`; 13.9.1 redacts them. Check before you retain or share a report, and look at its screenshots for private data. If neither is possible, report the login page only and say that the signed-in pages were not measured.

3. **Crawltest fallback.** If the Lighthouse CLI or Chrome is unavailable, fall back to field-mode crawler output: run `bun run crawltest` (or `bun run crawltest:preview` against a built preview) and read the emitted `logs/crawltest.json`. This provides web-vitals field data even when Lighthouse lab capture is not possible.

### No Served URL

Lighthouse measures a page fetched over HTTP. A target whose interface is not served (a desktop renderer loading `file://`, for example an Electron window) has nothing to measure. Do not start a server the project does not define in order to manufacture one. Such a target should not have this audit applied at all; its project profile or an audit override is where that is settled. If the audit is applied anyway, declare it unavailable under the rule below, with a reason that says what the interface is, file no finding, and stop. The audit stays stale.

### Data-Availability Rule (SKIPPED vs. PASS)

- When **at least one** real artifact (Lighthouse JSON or `logs/crawltest.json`) was parsed, proceed with the workflow and report only the scores supported by that data. In an aidd run, declare each artifact in the result's `instruments` array; without a verified instrument aidd removes the scores from the report.
- An artifact is evidence for the build it was taken from. Compare its `fetchTime` with the commit under review; an older one supports history, not a current score.
- When a report has a `runtimeError`, or entries in `runWarnings` that affect the load, say so and capture again before using its numbers.
- When only `logs/crawltest.json` is available, produce a crawltest-only Web Vitals report. Leave Lighthouse category scores unavailable; do not infer Performance, Accessibility, Best Practices, or SEO scores from crawler data.
- When **neither** a Lighthouse JSON nor a crawltest JSON artifact can be produced, the audit cannot be performed. Declare `auditStatus: "unavailable"` in the result, with an `unavailableReason` that states explicitly that no measurement artifact was available and what was attempted. A report, if you write one, **MUST** be marked **SKIPPED / data-unavailable** and **MUST NOT** report a passing score, score-like `N/A`, issue counts, recommendations, or implied PASS.
- File a High finding in that result only when the missing instrument is a defect of this project: its interface is served and nothing can produce a Lighthouse or crawltest artifact for it. File none when the target has nothing to measure.

## Processing Workflow

Follow these steps to analyze the provided JSON reports.

### Step 1: Ingestion and Validation

1. **Parse JSON:** Ingest the two JSON strings and parse them into structured objects.
2. **Initial Validation:** For each report, verify the presence of essential top-level keys: `categories`, `audits`, `requestedUrl`, `finalDisplayedUrl`, `fetchTime`, `lighthouseVersion`, `configSettings`.
3. **Version Check:** Record `lighthouseVersion`. Reports from Lighthouse <11 lack INP support; flag such reports and recommend rerunning with a current version. The version also decides which audit ids exist: Lighthouse 13 replaced most "opportunity" audits with **insight** audits (see [Audit ids by Lighthouse version](#audit-ids-by-lighthouse-version)).
4. **A missing audit key is never "no issue".** Before reading `audits['<id>']`, check that the key exists in this report. An absent key means "not present in this Lighthouse version": look up its replacement in the table, and if neither id exists, write **not reported by this Lighthouse version** for that item. Reading `undefined` and concluding the page has no third-party cost or no caching problem is the false pass this rule exists to prevent.
5. **Identify Key Information:** From each report, extract and store:
    - **URL Tested:** `requestedUrl` and `finalDisplayedUrl` (`finalUrl` is deprecated and repeats `mainDocumentUrl`, which does not follow a client-side redirect)
    - **Timestamp:** `fetchTime`
    - **Device Type:** `configSettings.formFactor` (`mobile` or `desktop`)
    - **Throttling Profile:** `configSettings.throttling` (detect custom profiles vs defaults)

### Step 2: Extract Category Scores with Business Impact

For both the mobile and desktop reports, extract the overall scores for the main Lighthouse categories. The score is a value from 0 to 1 and should be presented as a score out of 100.

- **Performance:** `categories.performance.score`
- **Accessibility:** `categories.accessibility.score`
- **Best Practices:** `categories['best-practices'].score`
- **SEO:** `categories.seo.score`

Create a comparison table for these scores with business impact interpretation.

**Business Context for Each Category**:

| Category           | Business Impact                                     | Stakeholder Concern                                                  |
| ------------------ | --------------------------------------------------- | -------------------------------------------------------------------- |
| **Performance**    | User retention, perceived quality, hosting cost     | **Product**: User abandonment; **Ops**: Bandwidth/CPU consumption    |
| **Accessibility**  | Legal compliance, market reach, brand reputation    | **Legal**: ADA/WCAG compliance; **Product**: Inclusive design        |
| **Best Practices** | Security, maintainability, technical debt           | **Engineering**: Technical risk; **Security**: Vulnerability surface |
| **SEO**            | Discoverability (only for publicly indexed deploys) | **Growth**: Traffic acquisition (if applicable)                      |

**Score Interpretation**:

These are Lighthouse's own ranges:

- **90-100**: Good
- **50-89**: Needs improvement
- **0-49**: Poor

**What the other scores do not say.** An accessibility score of 100 means that the automated checks passed on one page in one state. It is not WCAG conformance: keyboard operation, focus order and most labels in context need the manual checks in [FRONTEND.md](./FRONTEND.md) and [WEB_DESIGN_GUIDELINES.md](./WEB_DESIGN_GUIDELINES.md). A single failed check still matters in a report that scores above 90, so list failed accessibility audits by id whatever the score.

**Agentic Browsing.** Reports from Lighthouse 13.3 on can carry a fifth category, `categories['agentic-browsing']`. It is a ratio of passed checks rather than a score from 0 to 100, and it is still being developed. Mention it for public sites as information; do not average it with the other scores and do not file findings from it alone.

### Step 3: Extract Key Performance Metrics with Business Impact

Dive deeper into the performance category. Extract the primary metrics that constitute the Performance score. These are found within the `audits` object.

| Metric Name                     | JSON Path                                          | Unit | Business Impact                                                                      |
| ------------------------------- | -------------------------------------------------- | ---- | ------------------------------------------------------------------------------------ |
| First Contentful Paint (FCP)    | `audits['first-contentful-paint'].numericValue`    | ms   | User perception of loading speed                                                     |
| Largest Contentful Paint (LCP)  | `audits['largest-contentful-paint'].numericValue`  | ms   | **Core Web Vital**: perceived loading                                                |
| Speed Index (SI)                | `audits['speed-index'].numericValue`               | ms   | Visual loading experience                                                            |
| Total Blocking Time (TBT)       | `audits['total-blocking-time'].numericValue`       | ms   | Lab proxy for INP / interaction responsiveness                                       |
| Interaction to Next Paint (INP) | `audits['interaction-to-next-paint'].numericValue` | ms   | **Core Web Vital**: interaction responsiveness (field; may be absent in lab reports) |
| Cumulative Layout Shift (CLS)   | `audits['cumulative-layout-shift'].numericValue`   | -    | **Core Web Vital**: visual stability                                                 |

> **Note**: INP replaced FID as a Core Web Vital in **March 2024**. Do not extract, reference, or report on FID. A Lighthouse page load does not measure INP (no real user interactions): the audit runs only in timespan mode, so its key is absent from a normal report. Use **TBT** as the lab proxy and pull real INP from CrUX/PSI origin data or crawltest field measurements.

Create a detailed comparison table for these key metrics, showing the values for mobile and desktop side-by-side with pass/fail classification against current thresholds.

**Core Web Vitals: Current Thresholds** (source of truth: [PERFORMANCE.md](./PERFORMANCE.md)):

| Metric  | Good    | Needs Improvement | Poor    |
| ------- | ------- | ----------------- | ------- |
| **LCP** | ≤ 2.5s  | ≤ 4.0s            | > 4.0s  |
| **INP** | ≤ 200ms | ≤ 500ms           | > 500ms |
| **CLS** | ≤ 0.1   | ≤ 0.25            | > 0.25  |

**Stakeholder Translation**:

- **LCP > 4.0s**: "Users wait 4+ seconds to see main content; high abandonment risk"
- **TBT > 600ms / INP > 500ms**: "Page feels unresponsive to user interactions"
- **CLS > 0.25**: "Content jumps around while loading; frustrating user experience"

### Step 4: Identify and Prioritize Opportunities

The "Opportunities" section in Lighthouse suggests improvements with the highest potential impact.

1. **Filter for Opportunities:** Iterate through the `audits` object. In Lighthouse 11 and 12 these are audits where `details.type === 'opportunity'`. In Lighthouse 13 most of them are insight audits instead: ids ending in `-insight`, with a score of 0. A `null` score marks an insight as informative or not applicable, not as failed. Insights carry no weight in the Performance score, so do not predict a score change from them. Collect both kinds; a report where the `opportunity` filter finds almost nothing is a Lighthouse 13 report, not a fast page.
2. **Extract Savings:** For a legacy opportunity, extract `details.overallSavingsMs` (time) or `details.overallSavingsBytes` (data). For an insight, read `metricSavings` (per-metric milliseconds, for example `metricSavings.LCP`) and the byte figures in `details.items` where present. Where an insight carries no estimate, say so and rank it by which Core Web Vital it names rather than inventing a number.
3. **Apply Prioritization Framework:** Use the matrix below.
4. **Summarize Top 3:** List the top 3 opportunities for each platform with justification.

**Prioritization Framework**:

| Priority     | Criteria                                        | Typical Cadence     |
| ------------ | ----------------------------------------------- | ------------------- |
| **CRITICAL** | > 1s savings OR causes a Core Web Vital to fail | Immediate (1-2 wks) |
| **HIGH**     | 500ms-1s savings OR accessibility failure       | Next sprint         |
| **MEDIUM**   | 200-500ms savings OR best-practices failure     | Next quarter        |
| **LOW**      | < 200ms savings OR minor hygiene                | Backlog             |

**Impact Scoring Matrix**:

| Factor                     | Weight | Scoring                                                 |
| -------------------------- | ------ | ------------------------------------------------------- |
| **Time Savings**           | 40%    | >1s=10, 500ms-1s=7, 200-500ms=4, <200ms=1               |
| **Core Web Vitals Impact** | 30%    | Fixes failing CWV=10, improves CWV=7, no CWV impact=1   |
| **User Experience**        | 20%    | Critical UX=10, moderate=5, minor=1                     |
| **Implementation Effort**  | 10%    | Easy (1-2 days)=10, medium (1 week)=5, hard (>1 week)=1 |

**Total Score**: `(Time × 0.4) + (CWV × 0.3) + (UX × 0.2) + (Effort × 0.1)`

**Stakeholder Communication Template**:

```
Issue:               [Technical description]
User-Visible Impact: [What users actually experience]
Estimated Savings:   [From Lighthouse: overallSavingsMs / overallSavingsBytes]
CWV Linkage:         [Which CWV this affects, if any]
Implementation:      [Effort estimate]
Priority:            [Critical / High / Medium / Low with justification]
```

### Step 5: Analyze Diagnostics

Diagnostics provide additional information about how the page adheres to web development best practices.

1. **Filter for Diagnostics:** Identify relevant diagnostic audits.
2. **Extract Key Findings:**
    - `audits['mainthread-work-breakdown'].details.items` (time spent on script evaluation, parsing, etc.)
    - `audits['network-requests'].details.items` (large or slow requests)
    - Request chains, third-party cost and cache lifetimes, under whichever id this report carries (see the table below)
3. **Translate Findings:** Do not just list the data. Translate it into plain language. For example, if "Script Evaluation" is high in the main-thread breakdown, state: "Significant time is being spent executing JavaScript, which can delay interactivity."
4. **Cross-reference first-party tooling:** When Lighthouse flags compression or unused-JS findings (`uses-text-compression` or `document-latency-insight`, `unused-javascript`), confirm against the project's own measurement commands before promoting them. Spernakit-derived targets have `bun run verify-compression` and `bun run --cwd frontend build:analyze` (rollup-plugin-visualizer); on other targets use whatever bundle or asset report the project defines, and say which. Keep optimization decision-trees in [PERFORMANCE.md](./PERFORMANCE.md); this audit only corroborates, it does not duplicate the guidance.

#### Audit ids by Lighthouse version

Verified against `bunx lighthouse --list-all-audits` on 12.8.2 and 13.9.1 (2026-12-26). Lighthouse 12.8 already carries most insight ids next to the old ones. Re-run that command when the installed major changes; do not extend this table from memory.

| What it reports               | Lighthouse 11-12 id                                                       | Lighthouse 13 id                                                        |
| ----------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Request chains                | `critical-request-chains`                                                 | `network-dependency-tree-insight`                                       |
| Preconnect hints              | `uses-rel-preconnect`                                                     | `network-dependency-tree-insight`                                       |
| Render-blocking resources     | `render-blocking-resources`                                               | `render-blocking-insight`                                               |
| Third-party script cost       | `third-party-summary`                                                     | `third-parties-insight`                                                 |
| Cache lifetimes               | `uses-long-cache-ttl`                                                     | `cache-insight`                                                         |
| Text compression              | `uses-text-compression`                                                   | `document-latency-insight` (the HTML document only, see the note below) |
| HTTP/2 or later               | `uses-http2`                                                              | `modern-http-insight`                                                   |
| Image format, size, encoding  | `modern-image-formats`, `uses-responsive-images`, `uses-optimized-images` | `image-delivery-insight`                                                |
| Animated content format       | `efficient-animated-content`                                              | `image-delivery-insight` (GIF files above 100 KB)                       |
| LCP element and its phases    | `largest-contentful-paint-element`                                        | `lcp-breakdown-insight`                                                 |
| LCP image priority, lazy load | `prioritize-lcp-image`, `lcp-lazy-loaded`                                 | `lcp-discovery-insight`                                                 |
| Font display                  | `font-display`                                                            | `font-display-insight`                                                  |
| DOM size                      | `dom-size`                                                                | `dom-size-insight`                                                      |
| Legacy, duplicated JavaScript | `legacy-javascript`, `duplicated-javascript`                              | `legacy-javascript-insight`, `duplicated-javascript-insight`            |
| Viewport meta tag             | `viewport`                                                                | `viewport-insight`                                                      |
| Off-screen images             | `offscreen-images`                                                        | removed, no replacement                                                 |

> **Compression in Lighthouse 13**: `document-latency-insight` looks at the main document. An uncompressed script or stylesheet no longer has an audit of its own, so check the `Content-Encoding` of the largest text responses yourself.

Present under the same id in both: the metric audits (`first-contentful-paint`, `largest-contentful-paint`, `total-blocking-time`, `cumulative-layout-shift`, `speed-index`), `layout-shifts`, `mainthread-work-breakdown`, `network-requests`, `server-response-time`, `unused-javascript`, `unminified-javascript`, `bootup-time`. `cls-culprits-insight` names what moved. `interaction-to-next-paint` is listed in both and is filled only in timespan mode.

### Step 6: Cross-Check with Field/Crawler Data (Spernakit)

Before finalizing recommendations, cross-reference the single-URL Lighthouse view with multi-route crawler output when available:

1. Read `logs/crawltest.json` (if present). Use `bun scripts/crawltest-analyze.ts` for a summary.
2. Identify whether the flagged page is an outlier or representative of a site-wide regression.
3. If the lab (Lighthouse) and field (crawltest) ratings disagree sharply on LCP/FCP for **reports captured before 2026-04-05**, note the known measurement-configuration change as a possible cause and recommend re-measurement.

### Step 7: Filter Inapplicable Opportunities

Weigh each finding against the business context established at the top of the report. Do not apply a blanket rule in either direction.

- **Self-hosted or internal application**: suppress or de-prioritize findings that assume a CDN or edge the project does not use. Text compression stays relevant (the app serves through its own HTTP stack). HTTP/2 and later matter only if a reverse proxy is configured. `server-response-time` is read against the local network, not a global edge.
- **Public site on an edge or CDN**: caching, compression, HTTP version and SEO findings are in scope at full weight and must not be filtered as "internal tool" noise. Check them against the host's actual response headers before promoting.
- **Local tool**: network-topology findings are not applicable; say so once.

Use the id this report carries (table above). State explicitly which findings were filtered and why, so a reader with a different deployment does not chase or skip the wrong work.

### Step 8: Generate the Final Business-Focused Report

Synthesize all the extracted information into a single, well-structured Markdown report with the following sections:

1. **Executive Summary with Business Impact**
    - Overall performance scores for mobile and desktop
    - Biggest performance gap and its implications
    - Key stakeholder concerns and priorities
    - Tooling context (Lighthouse version, formFactor, throttling profile)

2. **Business Impact Dashboard**

    ```
    | Metric              | Current State     | Risk              | Impact                |
    | ------------------- | ----------------- | ----------------- | --------------------- |
    | Mobile Performance  | [Score]           | [High/Med/Low]    | [User-visible impact] |
    | Core Web Vitals     | [Pass/Fail]       | [Discoverability] | [Traffic impact]      |
    | User Experience     | [Assessment]      | [Abandonment]     | [Retention impact]    |
    ```

3. **Overall Score Comparison with Interpretation**
4. **Core Web Vitals & Performance Metrics with Business Translation**
5. **Priority Action Plan**: use the Step 4 framework, include CWV linkage for each item.
6. **Platform-Specific Analysis** (mobile vs desktop).
7. **Risk Assessment & Compliance**: accessibility, SEO (if applicable), security.
8. **Implementation Roadmap**: staged plan with success metrics.

---

## Example of AI Output

Here is an example of what the final report should look like after processing two hypothetical Lighthouse JSON files.

---

### Business-Focused Lighthouse Performance Analysis for `https://example.com`

Comparative analysis of Lighthouse 13 reports for desktop and mobile, run on `2026-12-01` against the production build (mobile: Moto G Power emulation, 4× CPU throttling; desktop: default Lighthouse desktop profile; median of five runs each).

#### Executive Summary

The site scores **92** on desktop and **65** on mobile. The 27-point gap indicates mobile-specific render and execution bottlenecks.

**Key observations**:

- **Mobile LCP 3.5s** fails the Core Web Vital threshold (≤ 2.5s).
- **Mobile TBT 280ms** suggests INP will also trend poor in the field.
- **CLS 0.01** is well within the good threshold on both platforms.

#### Business Impact Dashboard

| Metric             | Current State              | Risk                             | Impact                                 |
| ------------------ | -------------------------- | -------------------------------- | -------------------------------------- |
| Mobile Performance | 65/100 (Needs improvement) | HIGH: user abandonment           | Slow first impression on mobile users  |
| Core Web Vitals    | LCP failing on mobile      | MEDIUM: discoverability (if SEO) | Public deploys: ranking signal penalty |
| User Experience    | Degraded on mobile         | HIGH: perceived tool quality     | Users may prefer alternatives          |

#### Overall Score Comparison

| Category        | Mobile | Desktop | Interpretation                      |
| --------------- | :----: | :-----: | ----------------------------------- |
| **Performance** |   65   |   92    | Needs improvement on mobile         |
| Accessibility   |   95   |   95    | Good: one failed check, to be named |
| Best Practices  |  100   |   100   | Good: all automated checks passed   |
| SEO             |  100   |   100   | Good: non-performance SEO is strong |

#### Core Web Vitals & Performance Metrics

| Metric                          |   Mobile   | Desktop | Verdict                   |
| ------------------------------- | :--------: | :-----: | ------------------------- |
| First Contentful Paint (FCP)    |    2.1s    |  0.9s   | Mobile: needs improvement |
| Largest Contentful Paint (LCP)  |  **3.5s**  |  1.4s   | **FAILING on mobile**     |
| Speed Index (SI)                |    4.2s    |  1.2s   | Mobile: needs improvement |
| Total Blocking Time (TBT)       | **280 ms** |  45 ms  | Mobile: needs improvement |
| INP (field, via CrUX/crawltest) |   240 ms   |  80 ms  | Mobile: needs improvement |
| Cumulative Layout Shift (CLS)   |    0.01    |  0.01   | Passing                   |

#### Priority Action Plan

1. **Optimize and Defer Images (Critical)**: hero banner drives LCP.
    - **Action:** Serve AVIF/WebP, set explicit width/height, load the hero eagerly with `fetchpriority="high"`, and use `loading="lazy"` only below the fold.
    - **Estimated savings:** 1.2s
    - **CWV linkage:** Directly improves LCP.

2. **Eliminate Render-Blocking Resources (High)**
    - **Action:** Defer non-critical JS/CSS; inline critical CSS for above-the-fold.
    - **Estimated savings:** 650ms
    - **CWV linkage:** Improves LCP and FCP.

3. **Reduce Unused JavaScript (High)**
    - **Action:** Code-split by route; lazy-load heavy feature pages.
    - **Estimated savings:** 420ms
    - **CWV linkage:** Improves TBT / field INP.

#### Platform-Specific Opportunities

**Mobile Top 3:**

1. `image-delivery-insight`: smaller hero image (Est. Savings: 1.2s)
2. `render-blocking-insight`: two stylesheets (Est. Savings: 650ms)
3. `unused-javascript`: vendor chunk (Est. Savings: 420ms)

**Desktop Top 3:**

1. `image-delivery-insight`: smaller hero image (Est. Savings: 0.4s)
2. `document-latency-insight`: server response time (Est. Savings: 0.2s)
3. `network-dependency-tree-insight`: chained requests (no estimate; names LCP)

---

## Audit Checklist

### Critical Checks

- [ ] Lighthouse version recorded; reports from < v11 flagged (no INP support)
- [ ] The measured build identified; performance numbers come from a production build
- [ ] The page on screen (`finalDisplayedUrl`) is the page the report names
- [ ] Core Web Vitals passing (LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1)
- [ ] Mobile Performance score ≥ 70¹
- [ ] No render-blocking resources with > 1s impact
- [ ] No references to FID (retired March 2024); INP used instead
- [ ] Critical-path JavaScript ≤ 170KB compressed¹

> ¹ **Applicability:** The mobile-performance ≥ 70 and 170KB critical-path gates are **Critical** for publicly/mobile-served deployments. For internal-only, single-team tools not served over mobile networks, treat these two checks as **High** rather than Critical. The thresholds themselves match the [PERFORMANCE.md](./PERFORMANCE.md) budget (source of truth) and do not change.

### High Priority Checks

- [ ] Both mobile AND desktop reports analyzed
- [ ] Top 3 opportunities identified per platform with CWV linkage
- [ ] Accessibility score ≥ 90, and every failed accessibility audit listed by id
- [ ] SEO score ≥ 90 (for publicly indexed deployments)
- [ ] Crawltest field data consulted for multi-page context (if spernakit project)

### Medium Priority Checks

- [ ] Performance budget established and monitored
- [ ] Image optimization implemented (WebP/AVIF)
- [ ] Code splitting and lazy loading in place
- [ ] Caching strategies verified against actual deployment (browser + reverse proxy)
- [ ] Findings inapplicable to the target's established deployment explicitly filtered out, with the reason
- [ ] Every audit id read was confirmed present in the report; absent ids reported as not reported by this Lighthouse version

### Low Priority Checks

- [ ] Stakeholder communication template used
- [ ] Implementation roadmap documented with success metrics
- [ ] Performance trend tracked across runs (lab and field)
- [ ] Measurement-configuration changes (e.g., crawler `reportAllChanges` policy) noted when comparing historical reports

## Report Template

```markdown
# Lighthouse Audit Report - YYYY-MM-DD

## Executive Summary

**Status**: [MEASURED | CRAWLTEST-ONLY | SKIPPED / data-unavailable]
**URL**: [requestedUrl → finalDisplayedUrl]
**Build measured**: [production preview / deployed / development server, with commit]
**Runs per profile**: [number; median reported when more than one]
**Artifacts parsed**: [mobile JSON, desktop JSON, logs/crawltest.json]
**Lighthouse versions**: [versions from artifacts]
**Fetch times**: [timestamps]

If status is `SKIPPED / data-unavailable`, stop here after listing attempted acquisition steps.
Do not include scores, issue counts, or recommendations.

## Overall Score Comparison

| Category       |                 Mobile |                Desktop | Interpretation           |
| -------------- | ---------------------: | ---------------------: | ------------------------ |
| Performance    | [score or unavailable] | [score or unavailable] | [impact]                 |
| Accessibility  | [score or unavailable] | [score or unavailable] | [impact]                 |
| Best Practices | [score or unavailable] | [score or unavailable] | [impact]                 |
| SEO            | [score or unavailable] | [score or unavailable] | [public-indexing caveat] |

## Core Web Vitals and Performance Metrics

| Metric |                       Mobile |                      Desktop | Crawltest field context | Verdict   |
| ------ | ---------------------------: | ---------------------------: | ----------------------- | --------- |
| LCP    |                      [value] |                      [value] | [route trend]           | [verdict] |
| INP    | [field value or unavailable] | [field value or unavailable] | [route trend]           | [verdict] |
| CLS    |                      [value] |                      [value] | [route trend]           | [verdict] |
| TBT    |                      [value] |                      [value] | Lab proxy for INP       | [verdict] |

## Priority Action Plan

| Priority                   | Issue   | User-visible impact | Evidence             | Recommended action |
| -------------------------- | ------- | ------------------- | -------------------- | ------------------ |
| [Critical/High/Medium/Low] | [issue] | [impact]            | [audit id / savings] | [action]           |
```

## Deliverables

- A Lighthouse report at `.aidd/audit-reports/LIGHTHOUSE-YYYY-MM-DD.md`.
- In an aidd run, an `instruments` entry for every artifact a number came from.
- The mobile and desktop Lighthouse JSON artifacts when available, or a clear note that only `logs/crawltest.json` was available.
- A result declaring the audit unavailable, with the attempted acquisition steps as its reason, when no measurement artifact can be produced.
- Feature.json remediation entries only for findings supported by parsed artifacts and deduplicated against existing backlog items.
