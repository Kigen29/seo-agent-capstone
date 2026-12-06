import type { Finding } from '@seo/core'
import {
  createPsiClient,
  evaluatePageSpeed,
  PsiPermissionError,
  PsiRateLimitError,
  type PsiRun,
  type PsiStrategy,
} from '@seo/connectors'
import { isHtmlPage, type CrawledPage } from '@seo/crawler'

/** Pages to run Lighthouse on: the homepage and the next shallowest. Each costs two runs. */
export const LAB_PAGES = 3

const STRATEGIES: readonly PsiStrategy[] = ['mobile', 'desktop']

export interface LabResult {
  findings: Finding[]
  runs: PsiRun[]
  /** One or two sentences for the performance axis note. Empty when nothing was attempted. */
  note: string
}

/**
 * The pages worth a Lighthouse run: indexable HTML pages that loaded, homepage first, then the
 * shallowest paths. Shallow pages are the ones navigation links to and visitors land on; the order
 * is by path, not by crawl order, so the same site gives the same pages on every audit.
 *
 * The homepage is the page the seed landed on, wherever it redirected to (a site that sends `/` to
 * `/en/home` still has that as its homepage), so it is found by the seed, not by its path.
 */
export function labPages(pages: readonly CrawledPage[], seed: string, limit = LAB_PAGES): string[] {
  const eligible = pages.filter(
    (page) =>
      page.status === 200 &&
      !page.error &&
      isHtmlPage(page) &&
      page.extract.metaRobots.index &&
      !/noindex|none/i.test(page.xRobotsTag ?? page.headers['x-robots-tag'] ?? ''),
  )
  const seedHref = normalise(seed)
  const home = eligible.find((page) => normalise(page.url) === seedHref)?.finalUrl
  const depth = (url: string) => new URL(url).pathname.split('/').filter(Boolean).length
  const rest = [...new Set(eligible.map((page) => page.finalUrl))]
    .filter((url) => url !== home)
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
  return [...(home ? [home] : []), ...rest].slice(0, limit)
}

const normalise = (url: string) => new URL(url).href

/**
 * Run PageSpeed Insights, as a phone and as a desktop, on the site's key pages.
 *
 * Lab diagnostics for the performance axis (ADR-0051): they say why a page is slow, and they are
 * there whether or not the site has CrUX field data, which most small sites do not. They never
 * set the axis score. Like the CrUX step, nothing here can fail the audit: no key, a refused key,
 * a spent quota or a failed run each leave a note and no findings, and a run that failed is simply
 * not reported rather than treated as a fast page.
 */
export async function measureLab(
  siteId: string,
  urls: readonly string[],
  apiKey: string | undefined,
  observedAt: string,
  fetchImpl?: typeof globalThis.fetch,
): Promise<LabResult> {
  if (urls.length === 0) return { findings: [], runs: [], note: '' }
  if (!apiKey) {
    return {
      findings: [],
      runs: [],
      note:
        'Lab diagnostics (PageSpeed Insights) were not run: set GOOGLE_PSI_API_KEY, or enable the ' +
        'PageSpeed Insights API on the project of GOOGLE_CRUX_API_KEY.',
    }
  }

  const client = createPsiClient({ apiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) })
  const attempts = await Promise.allSettled(
    urls.flatMap((url) => STRATEGIES.map((strategy) => client.run(url, strategy))),
  )
  const runs = attempts.flatMap((attempt) =>
    attempt.status === 'fulfilled' ? [attempt.value] : [],
  )
  const failures = attempts.flatMap((attempt) =>
    attempt.status === 'rejected' ? [attempt.reason as unknown] : [],
  )

  if (runs.length === 0) {
    const reason = failures.find((error) => error instanceof PsiPermissionError)
      ? 'the API key is not allowed to call PageSpeed Insights (enable the API on its Google Cloud project)'
      : failures.find((error) => error instanceof PsiRateLimitError)
        ? 'PageSpeed Insights rate-limited the request or the daily quota is spent'
        : 'every PageSpeed Insights run failed'
    return {
      findings: [],
      runs: [],
      note: `Lab diagnostics were not available this run: ${reason}.`,
    }
  }

  return {
    findings: evaluatePageSpeed(siteId, runs, observedAt),
    runs,
    note: summarise(runs, attempts.length),
  }
}

/** "Lab (PageSpeed Insights, Lighthouse 13.0.1): homepage scores 54 on a phone and 91 on a desktop; ..." */
function summarise(runs: readonly PsiRun[], attempted: number): string {
  const home = runs[0]!.url // labPages puts the homepage first, and runs keep that order
  const score = (strategy: PsiStrategy) =>
    runs.find((run) => run.url === home && run.strategy === strategy)?.score
  const phone = score('mobile')
  const desktop = score('desktop')
  const scores = [
    phone != null ? `${phone} on a phone` : null,
    desktop != null ? `${desktop} on a desktop` : null,
  ].filter(Boolean)
  const pages = new Set(runs.map((run) => run.url)).size

  return (
    `Lab diagnostics (PageSpeed Insights, Lighthouse ${runs[0]!.lighthouseVersion}) on ${pages} ` +
    `page${pages === 1 ? '' : 's'}${scores.length ? `: ${new URL(home).pathname === '/' ? 'the homepage' : home} scores ${scores.join(' and ')}` : ''}` +
    `${runs.length < attempted ? `, ${attempted - runs.length} of ${attempted} runs failed` : ''}. ` +
    'Lab results point to causes and are not part of the score.'
  )
}
