import type { PsiImprovement, PsiRun, PsiStrategy } from './types.js'

const ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed'

/** Lighthouse runs a real page load on Google's side; a slow site can take most of a minute. */
const TIMEOUT_MS = 90_000

/** Thrown when PageSpeed Insights rate-limits us or the key's daily quota is spent. */
export class PsiRateLimitError extends Error {
  constructor() {
    super('PageSpeed Insights rate limit or daily quota exceeded.')
    this.name = 'PsiRateLimitError'
  }
}

/** Thrown when the key is not allowed to call PageSpeed Insights (the API is not enabled on its project). */
export class PsiPermissionError extends Error {
  constructor(detail: string) {
    super(`PageSpeed Insights refused the API key: ${detail}`)
    this.name = 'PsiPermissionError'
  }
}

export interface PsiClientOptions {
  apiKey: string
  /** Injected so a contract test can drive the client without touching the network. */
  fetch?: typeof globalThis.fetch
}

/**
 * The PageSpeed Insights client. Runs Lighthouse on one URL, as a phone or as a desktop.
 *
 * A client, not a judge: it returns the lab numbers Lighthouse measured and the improvements it
 * suggested, and nothing more. What deserves a finding is decided in `evaluate.ts`. And these are
 * lab numbers from one simulated load (ADR-0010): they explain why a page is slow, they are never
 * the performance score.
 */
export function createPsiClient(options: PsiClientOptions) {
  const doFetch = options.fetch ?? globalThis.fetch

  async function run(url: string, strategy: PsiStrategy): Promise<PsiRun> {
    const query = new URLSearchParams({
      url,
      strategy,
      category: 'performance',
      key: options.apiKey,
    })
    const response = await doFetch(`${ENDPOINT}?${query}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    if (response.status === 429) throw new PsiRateLimitError()
    if (response.status === 403) {
      const body = await response.text().catch(() => '')
      throw new PsiPermissionError(errorMessage(body))
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`PageSpeed Insights request failed: ${response.status} ${errorMessage(body)}`)
    }

    return toRun(url, strategy, (await response.json()) as PsiApiResponse)
  }

  return { run }
}

function errorMessage(body: string): string {
  try {
    return (
      (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? body.slice(0, 200)
    )
  } catch {
    return body.slice(0, 200)
  }
}

interface LighthouseAudit {
  id?: string
  title?: string
  score?: number | null
  numericValue?: number
  displayValue?: string
  metricSavings?: Partial<Record<'LCP' | 'FCP' | 'CLS' | 'TBT' | 'INP', number>>
  details?: { type?: string; overallSavingsMs?: number; overallSavingsBytes?: number }
}

interface PsiApiResponse {
  lighthouseResult: {
    requestedUrl?: string
    finalUrl?: string
    finalDisplayedUrl?: string
    lighthouseVersion: string
    categories: { performance?: { score: number | null } }
    audits: Record<string, LighthouseAudit>
  }
}

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

function toRun(url: string, strategy: PsiStrategy, data: PsiApiResponse): PsiRun {
  const lighthouse = data.lighthouseResult
  const audits = lighthouse.audits ?? {}
  const metric = (id: string) => finite(audits[id]?.numericValue)
  const score = lighthouse.categories?.performance?.score

  return {
    url,
    finalUrl: lighthouse.finalDisplayedUrl ?? lighthouse.finalUrl ?? url,
    strategy,
    lighthouseVersion: lighthouse.lighthouseVersion,
    score: typeof score === 'number' ? Math.round(score * 100) : null,
    metrics: {
      lcp: metric('largest-contentful-paint'),
      cls: metric('cumulative-layout-shift'),
      tbt: metric('total-blocking-time'),
      fcp: metric('first-contentful-paint'),
      speedIndex: metric('speed-index'),
    },
    improvements: improvements(audits),
  }
}

/**
 * The improvements Lighthouse suggested, in one shape whichever Lighthouse ran.
 *
 * When a run carries insight audits they are the current form, and the older opportunity audits
 * in the same run repeat them under other ids; reading both would report each problem twice.
 * So insights win when there are any, and opportunities are read only from runs without them.
 * A passing audit (score 1) is not an improvement, whatever saving it lists.
 */
function improvements(audits: Record<string, LighthouseAudit>): PsiImprovement[] {
  const entries = Object.entries(audits)
  const insights = entries.filter(([id]) => id.endsWith('-insight'))
  const source =
    insights.length > 0 ? insights : entries.filter(([, a]) => a.details?.type === 'opportunity')

  return source
    .filter(([, audit]) => audit.score !== 1 && audit.score !== undefined)
    .map(([id, audit]) => {
      const savings = audit.metricSavings ?? {}
      const savingsMs = Math.max(
        finite(savings.LCP) ?? 0,
        finite(savings.FCP) ?? 0,
        finite(audit.details?.overallSavingsMs) ?? 0,
      )
      const bytes = finite(audit.details?.overallSavingsBytes)
      return {
        id,
        title: audit.title ?? id,
        ...(audit.displayValue ? { displayValue: audit.displayValue } : {}),
        savingsMs,
        savingsCls: finite(savings.CLS) ?? 0,
        ...(bytes !== undefined ? { savingsBytes: bytes } : {}),
      }
    })
    .filter((item) => item.savingsMs > 0 || item.savingsCls > 0)
}
