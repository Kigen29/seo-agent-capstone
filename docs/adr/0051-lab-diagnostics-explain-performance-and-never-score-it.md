# ADR-0051: Lab diagnostics explain performance and never score it

- Status: Accepted; extends ADR-0010
- Date: 2026-12-06

## Context

ADR-0010 scores the performance axis from CrUX field data only, because that is what real visitors experience and what Google ranks on. Lighthouse is lab data: one simulated load, numbers that move 10 to 20% between runs, and no INP at all.

That decision holds. It left two gaps.

Most small sites have no CrUX record. Most of the sites audited so far are below the traffic CrUX needs, so their performance axis says "not measured" on every audit, and the backlog has nothing to act on.

And where CrUX does have a record, it says that LCP is poor, not why. The cause (a render-blocking stylesheet, an oversized hero image, a layout shift from a late banner) is exactly what a Lighthouse run names.

## Decision

**1. Run PageSpeed Insights on every audit, as a phone and as a desktop.** On the homepage (the page the seed landed on) and the next two shallowest indexable HTML pages (neither meta robots nor `X-Robots-Tag` says noindex), sorted by path so the same pages are chosen each time. Six runs per audit, in parallel with the CrUX lookup.

**2. Lab findings go in the backlog, with `psi` evidence.**

| Rule | Finding |
|---|---|
| PERF-101 | Lab LCP outside the good band, per device, against the field thresholds |
| PERF-102 | Total Blocking Time outside the good band (200 ms good, 600 ms poor), per device. Lighthouse's stand-in for INP. |
| PERF-103 | Lab CLS outside the good band, per device |
| PERF-110 | One finding per kind of improvement Lighthouse suggested, across pages and devices, when it estimates at least 300 ms or 0.05 of layout shift |

An improvement is identified by Lighthouse's current insight id. An older opportunity audit is mapped to the insight that replaced it, so a finding keeps its identity, status and history across Lighthouse versions, and an opportunity with no insight equivalent is still reported.

Severity is at most medium, confidence is 0.7 for metrics and 0.6 for improvements, and every falsification says that the result is lab data, not what Google ranks on, and should be judged on two or three runs.

**3. They never set the score.** The scorecard leaves `psi` findings out of `scoreAxis`. They still count in the axis's findings, its top findings and the totals. An axis CrUX did not measure stays not measured and has no score, and its top findings are the lab findings, so the first things to look at are still shown.

**4. Nothing here fails an audit.** No key, a refused key, a spent quota or a failed run each leave a sentence in the performance axis note and no findings. A run that failed is absent, never read as a fast page.

**5. The key.** The first non-blank of `GOOGLE_PSI_API_KEY` and `GOOGLE_CRUX_API_KEY`. One key serves both when the PageSpeed Insights API is enabled on its Google Cloud project. Keyless calls share a global quota that is usually spent, so they are not attempted.

## Consequences

- Sites too small for CrUX get performance findings for the first time, labelled as lab results.
- The score means what it meant before: a lab result cannot turn the axis green or red.
- An audit makes six more external calls. PageSpeed Insights allows 25,000 queries a day per key, so this is free at our volume (ADR-0006).
- A Lighthouse run can take most of a minute; running in parallel with CrUX and with each other keeps that to roughly one run's time.
- Lighthouse's improvement ids change between versions. The contract test pins both the insight and the older opportunity shapes, so a change shows up in CI.
