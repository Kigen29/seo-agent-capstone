import { parseFinding, type Finding } from '@seo/core'
import { THRESHOLDS } from '../crux/thresholds.js'
import type { PsiImprovement, PsiRun, PsiStrategy } from './types.js'

/**
 * Lab findings from PageSpeed Insights: what makes a page slow in a Lighthouse run, on a phone
 * and on a desktop.
 *
 * These are diagnostics, not the performance score (ADR-0010, ADR-0051). Lighthouse loads the page
 * once, on simulated hardware and network, so its numbers vary from run to run and are not what
 * Google ranks on. What they are good for is the cause: which image, script or layout shift is in
 * the way. Every finding here carries `psi` evidence, which the scorecard leaves out of the score,
 * and says in its falsification that a lab result is not a field result.
 *
 * Like the CrUX evaluator, nothing in the good band is reported, and a page or strategy that had
 * no run is simply absent: a failed run is not a fast page.
 */

/** The lab metrics we report, against the same bands Google uses for the field versions. */
const LAB: Record<
  'lcp' | 'tbt' | 'cls',
  {
    ruleId: string
    label: string
    good: number
    poor: number
    unit: 'ms' | 'score'
    impact: [number, number]
    effort: Finding['estimatedEffort']
  }
> = {
  lcp: {
    ruleId: 'PERF-101',
    label: 'Largest Contentful Paint',
    good: THRESHOLDS.lcp.goodAtOrBelow,
    poor: THRESHOLDS.lcp.poorAbove,
    unit: 'ms',
    impact: [50, 30],
    effort: 'medium',
  },
  // Lighthouse cannot measure INP; Total Blocking Time is its lab stand-in for responsiveness.
  // Bands are Lighthouse's own for TBT.
  tbt: {
    ruleId: 'PERF-102',
    label: 'Total Blocking Time',
    good: 200,
    poor: 600,
    unit: 'ms',
    impact: [40, 25],
    effort: 'large',
  },
  cls: {
    ruleId: 'PERF-103',
    label: 'Cumulative Layout Shift',
    good: THRESHOLDS.cls.goodAtOrBelow,
    poor: THRESHOLDS.cls.poorAbove,
    unit: 'score',
    impact: [35, 20],
    effort: 'small',
  },
}

/** An improvement worth a finding saves at least this much paint time, or this much layout shift. */
const MIN_SAVINGS_MS = 300
const MIN_SAVINGS_CLS = 0.05

const IMPROVEMENT_RULE = 'PERF-110'

const DEVICE: Record<PsiStrategy, string> = { mobile: 'on a phone', desktop: 'on a desktop' }

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const show = (unit: 'ms' | 'score', value: number) =>
  unit === 'ms' ? seconds(value) : value.toFixed(2)

const LAB_CAVEAT =
  'This is a lab result from one Lighthouse run on simulated hardware, not what real visitors ' +
  'experience and not what Google ranks on (that is CrUX field data). Lab numbers vary by ' +
  'around 10 to 20% between runs, so judge on two or three runs, not one. ' +
  'When the fix shows in the lab, CrUX field data can take up to 28 days to reflect it.'

export function evaluatePageSpeed(
  siteId: string,
  runs: readonly PsiRun[],
  observedAt: string,
): Finding[] {
  return [
    ...metricFindings(siteId, runs, observedAt),
    ...improvementFindings(siteId, runs, observedAt),
  ]
}

/** One finding per lab metric per device, naming every page outside the good band, worst first. */
function metricFindings(siteId: string, runs: readonly PsiRun[], observedAt: string): Finding[] {
  const findings: Finding[] = []

  for (const [key, spec] of Object.entries(LAB) as [
    keyof typeof LAB,
    (typeof LAB)[keyof typeof LAB],
  ][]) {
    for (const strategy of ['mobile', 'desktop'] as const) {
      const over = runs
        .filter((run) => run.strategy === strategy)
        .map((run) => ({ run, value: run.metrics[key] }))
        .filter(
          (entry): entry is { run: PsiRun; value: number } =>
            entry.value !== undefined && entry.value > spec.good,
        )
        .sort((a, b) => b.value - a.value)
      const worst = over[0]
      if (!worst) continue

      const poor = worst.value > spec.poor
      const pages =
        over.length === 1
          ? worst.run.finalUrl
          : `${over.length} pages (worst ${worst.run.finalUrl})`

      findings.push(
        parseFinding({
          id: `${spec.ruleId}#${strategy}`,
          siteId,
          ruleId: spec.ruleId,
          axis: 'performance',
          severity: poor ? 'medium' : 'low',
          // The measurement is real but it is one simulated load: less certain than field data.
          confidence: 0.7,
          title:
            `Lab ${spec.label} ${DEVICE[strategy]} is ${poor ? 'poor' : 'below good'}: ` +
            `${show(spec.unit, worst.value)} on ${pages} (good is ${show(spec.unit, spec.good)} or better)`,
          subject: strategy,
          evidence: {
            kind: 'metric',
            observedAt,
            source: 'psi',
            metric: `${spec.label} (lab, ${strategy})`,
            value: worst.value,
            unit: spec.unit,
            url: worst.run.finalUrl,
          },
          affectedUrls: over.map((entry) => entry.run.finalUrl),
          estimatedEffort: spec.effort,
          estimatedImpact: poor ? spec.impact[0] : spec.impact[1],
          falsification:
            `Run PageSpeed Insights with strategy ${strategy} on ${worst.run.finalUrl} again. ` +
            `This was wrong if lab ${spec.label} is ${show(spec.unit, spec.good)} or better on ` +
            `two consecutive runs. ${LAB_CAVEAT}` +
            (key === 'tbt'
              ? ' Total Blocking Time is a lab stand-in for responsiveness: Lighthouse cannot measure INP.'
              : ''),
          fixable: false,
          status: 'open',
        }),
      )
    }
  }

  return findings
}

/**
 * One finding per kind of improvement (render-blocking requests, image delivery, ...), across
 * every page and both devices where Lighthouse estimated a worthwhile saving. Grouped by kind
 * because the fix is usually one change to the site's template, not one per page.
 */
function improvementFindings(
  siteId: string,
  runs: readonly PsiRun[],
  observedAt: string,
): Finding[] {
  const byId = new Map<string, { item: PsiImprovement; run: PsiRun }[]>()
  for (const run of runs) {
    for (const item of run.improvements) {
      if (item.savingsMs < MIN_SAVINGS_MS && item.savingsCls < MIN_SAVINGS_CLS) continue
      byId.set(item.id, [...(byId.get(item.id) ?? []), { item, run }])
    }
  }

  return [...byId.entries()].map(([id, hits]) => {
    // The finding is reported on the measure that qualified it: time when any hit saves enough
    // time, otherwise layout shift. The hit it is described from is the best on that measure, so
    // a large but sub-threshold time saving never stands in for the shift that qualified it.
    const byTime = hits.some((hit) => hit.item.savingsMs >= MIN_SAVINGS_MS)
    hits.sort((a, b) =>
      byTime ? b.item.savingsMs - a.item.savingsMs : b.item.savingsCls - a.item.savingsCls,
    )
    const { item, run } = hits[0]!
    const devices = [...new Set(hits.map((hit) => hit.run.strategy))]
    const urls = [...new Set(hits.map((hit) => hit.run.finalUrl))]
    const saving = byTime
      ? `about ${seconds(item.savingsMs)} of load time`
      : `${item.savingsCls.toFixed(2)} of layout shift`
    const where = devices.length === 2 ? 'on phones and desktops' : DEVICE[run.strategy]

    return parseFinding({
      id: `${IMPROVEMENT_RULE}#${id}`,
      siteId,
      ruleId: IMPROVEMENT_RULE,
      axis: 'performance',
      severity: item.savingsMs >= 1000 ? 'medium' : 'low',
      // Lighthouse's savings are its own estimates from a simulated load: a direction, not a promise.
      confidence: 0.6,
      title: `${item.title}: could save ${saving} ${where} (lab, ${urls.length} page${urls.length === 1 ? '' : 's'})`,
      subject: id,
      evidence: {
        kind: 'metric',
        observedAt,
        source: 'psi',
        metric: `${item.title} estimated saving (lab, ${run.strategy})`,
        value: byTime ? item.savingsMs : item.savingsCls,
        unit: byTime ? 'ms' : 'score',
        url: run.finalUrl,
      },
      affectedUrls: urls,
      estimatedEffort: EFFORT[id] ?? 'medium',
      estimatedImpact: Math.min(
        60,
        Math.max(10, Math.round(byTime ? item.savingsMs / 50 : item.savingsCls * 200)),
      ),
      falsification:
        `Run PageSpeed Insights with strategy ${run.strategy} on ${run.finalUrl} again and open ` +
        `"${item.title}". This was wrong if Lighthouse no longer lists it, or estimates a saving ` +
        `under ${byTime ? `${MIN_SAVINGS_MS} ms` : MIN_SAVINGS_CLS} on two consecutive runs. ${LAB_CAVEAT}`,
      fixable: false,
      status: 'open',
    })
  })
}

/** Image and caching fixes are usually configuration; script and render work is code. */
const EFFORT: Record<string, Finding['estimatedEffort']> = {
  'image-delivery-insight': 'small',
  'uses-optimized-images': 'small',
  'modern-image-formats': 'small',
  'uses-responsive-images': 'small',
  'offscreen-images': 'small',
  'cache-insight': 'small',
  'uses-long-cache-ttl': 'small',
  'document-latency-insight': 'small',
  'uses-text-compression': 'small',
  'font-display-insight': 'small',
  'render-blocking-insight': 'medium',
  'render-blocking-resources': 'medium',
  'unused-javascript': 'medium',
  'legacy-javascript-insight': 'medium',
  'third-parties-insight': 'medium',
  'lcp-discovery-insight': 'small',
  'cls-culprits-insight': 'small',
}
