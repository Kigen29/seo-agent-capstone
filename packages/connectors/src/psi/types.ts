/** PageSpeed Insights runs Lighthouse twice per page: as a phone and as a desktop. */
export type PsiStrategy = 'mobile' | 'desktop'

/**
 * A change Lighthouse estimates would speed the page up, with its estimated saving.
 *
 * Lighthouse 12 reported these as "opportunity" audits with `overallSavingsMs`; from 12.x it adds
 * "insight" audits with `metricSavings`, and 13 drops the old ones. The client reads whichever the
 * run returned and turns both into this one shape.
 */
export interface PsiImprovement {
  /** Lighthouse's audit id, e.g. "render-blocking-insight". Stable across runs. */
  id: string
  title: string
  /** Lighthouse's own summary of the saving, e.g. "Est savings of 1,200 ms", when it gave one. */
  displayValue?: string
  /** Estimated saving on the paint metrics (LCP or FCP, whichever is larger), in ms. */
  savingsMs: number
  /** Estimated reduction in layout shift, when the improvement is about layout shift. */
  savingsCls: number
  /** Bytes it would save, when Lighthouse reported it. */
  savingsBytes?: number
}

/** One Lighthouse run of one page, as PageSpeed Insights reported it. */
export interface PsiRun {
  /** The URL that was asked for. */
  url: string
  /** Where Lighthouse ended up after redirects. */
  finalUrl: string
  strategy: PsiStrategy
  lighthouseVersion: string
  /** Lighthouse's 0..100 performance score for this run. A lab number, never a field one. */
  score: number | null
  /** Lab metrics in ms, except cls, which is unitless. Absent when Lighthouse did not report it. */
  metrics: {
    lcp?: number
    cls?: number
    tbt?: number
    fcp?: number
    speedIndex?: number
  }
  improvements: PsiImprovement[]
}
