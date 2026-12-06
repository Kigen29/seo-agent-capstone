import { describe, expect, it, vi } from 'vitest'
import { createPsiClient, PsiPermissionError, PsiRateLimitError } from '../src/psi/client.js'

/**
 * A contract test for PageSpeed Insights v5: it pins the response shape we read, so a change on
 * Google's side shows up as a red test rather than as audits that quietly report no lab data.
 *
 * Two fixtures, because Lighthouse changed how it reports improvements: 12 and earlier used
 * "opportunity" audits with overallSavingsMs, newer runs use "-insight" audits with
 * metricSavings and still carry some old ones alongside. Both shapes were taken from live
 * responses and trimmed to the fields we read.
 */

const INSIGHT_BODY = {
  lighthouseResult: {
    requestedUrl: 'https://example.com/',
    finalUrl: 'https://example.com/',
    finalDisplayedUrl: 'https://www.example.com/',
    lighthouseVersion: '13.0.1',
    categories: { performance: { score: 0.54 } },
    audits: {
      'largest-contentful-paint': { numericValue: 5210.4 },
      'cumulative-layout-shift': { numericValue: 0.012 },
      'total-blocking-time': { numericValue: 340 },
      'first-contentful-paint': { numericValue: 1800 },
      'speed-index': { numericValue: 4100 },
      'render-blocking-insight': {
        title: 'Render blocking requests',
        score: 0,
        displayValue: 'Est savings of 1,200 ms',
        metricSavings: { FCP: 1200, LCP: 900 },
      },
      'image-delivery-insight': {
        title: 'Improve image delivery',
        score: 0.5,
        metricSavings: { LCP: 450 },
        details: { type: 'table' },
      },
      'cls-culprits-insight': {
        title: 'Layout shift culprits',
        score: 0,
        metricSavings: { CLS: 0.08 },
      },
      // Passing: listed savings must not become an improvement.
      'cache-insight': {
        title: 'Use efficient cache lifetimes',
        score: 1,
        metricSavings: { LCP: 600 },
      },
      // Informative (null score) and no saving: not an improvement either.
      'third-parties-insight': { title: '3rd parties', score: null, metricSavings: {} },
      // A legacy opportunity whose insight is in the same run: a repeat, so it is ignored.
      'render-blocking-resources': {
        title: 'Eliminate render-blocking resources',
        score: 0,
        details: { type: 'opportunity', overallSavingsMs: 1200 },
      },
      // A legacy opportunity with no insight equivalent: kept.
      'unused-javascript': {
        title: 'Reduce unused JavaScript',
        score: 0.4,
        details: { type: 'opportunity', overallSavingsMs: 600 },
      },
    },
  },
}

const OPPORTUNITY_BODY = {
  lighthouseResult: {
    finalUrl: 'https://example.com/about',
    lighthouseVersion: '12.0.0',
    categories: { performance: { score: 0.9 } },
    audits: {
      'largest-contentful-paint': { numericValue: 2100 },
      'unused-javascript': {
        title: 'Reduce unused JavaScript',
        score: 0.3,
        details: { type: 'opportunity', overallSavingsMs: 750, overallSavingsBytes: 120_000 },
      },
      'uses-long-cache-ttl': { title: 'Cache', score: 0.4, details: { type: 'table' } },
    },
  },
}

const respond = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response)

describe('the PageSpeed Insights client', () => {
  it('asks for one strategy, the performance category, with the key', async () => {
    const fetch = respond(200, INSIGHT_BODY)
    await createPsiClient({ apiKey: 'k', fetch }).run('https://example.com/', 'desktop')

    const url = new URL(fetch.mock.calls[0]![0] as string)
    expect(url.origin + url.pathname).toBe(
      'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
    )
    expect(url.searchParams.get('url')).toBe('https://example.com/')
    expect(url.searchParams.get('strategy')).toBe('desktop')
    expect(url.searchParams.get('category')).toBe('performance')
    expect(url.searchParams.get('key')).toBe('k')
  })

  it('reads the score, lab metrics and the final displayed URL', async () => {
    const run = await createPsiClient({ apiKey: 'k', fetch: respond(200, INSIGHT_BODY) }).run(
      'https://example.com/',
      'mobile',
    )

    expect(run).toMatchObject({
      url: 'https://example.com/',
      finalUrl: 'https://www.example.com/',
      strategy: 'mobile',
      lighthouseVersion: '13.0.1',
      score: 54,
      metrics: { lcp: 5210.4, cls: 0.012, tbt: 340, fcp: 1800, speedIndex: 4100 },
    })
  })

  it('reads insight audits, skips passing and empty ones, and ignores old opportunities beside them', async () => {
    const run = await createPsiClient({ apiKey: 'k', fetch: respond(200, INSIGHT_BODY) }).run(
      'https://example.com/',
      'mobile',
    )

    expect(run.improvements).toEqual([
      {
        id: 'render-blocking-insight',
        title: 'Render blocking requests',
        displayValue: 'Est savings of 1,200 ms',
        savingsMs: 1200,
        savingsCls: 0,
      },
      {
        id: 'image-delivery-insight',
        title: 'Improve image delivery',
        savingsMs: 450,
        savingsCls: 0,
      },
      {
        id: 'cls-culprits-insight',
        title: 'Layout shift culprits',
        savingsMs: 0,
        savingsCls: 0.08,
      },
      { id: 'unused-javascript', title: 'Reduce unused JavaScript', savingsMs: 600, savingsCls: 0 },
    ])
  })

  it('reports an old opportunity under the insight that replaced it, merging two into one', async () => {
    const body = {
      lighthouseResult: {
        finalUrl: 'https://example.com/',
        lighthouseVersion: '11.7.0',
        categories: { performance: { score: 0.6 } },
        audits: {
          'modern-image-formats': {
            title: 'Serve images in next-gen formats',
            score: 0,
            details: { type: 'opportunity', overallSavingsMs: 900 },
          },
          'uses-optimized-images': {
            title: 'Efficiently encode images',
            score: 0,
            details: { type: 'opportunity', overallSavingsMs: 400 },
          },
        },
      },
    }
    const run = await createPsiClient({ apiKey: 'k', fetch: respond(200, body) }).run(
      'https://example.com/',
      'mobile',
    )

    expect(run.improvements).toEqual([
      {
        id: 'image-delivery-insight',
        title: 'Serve images in next-gen formats',
        savingsMs: 900,
        savingsCls: 0,
      },
    ])
  })

  it('reads legacy opportunity audits from a run with no insights', async () => {
    const run = await createPsiClient({ apiKey: 'k', fetch: respond(200, OPPORTUNITY_BODY) }).run(
      'https://example.com/about',
      'desktop',
    )

    expect(run.score).toBe(90)
    expect(run.metrics.tbt).toBeUndefined()
    expect(run.improvements).toEqual([
      {
        id: 'unused-javascript',
        title: 'Reduce unused JavaScript',
        savingsMs: 750,
        savingsCls: 0,
        savingsBytes: 120_000,
      },
    ])
  })

  it('throws a rate-limit error on 429', async () => {
    const client = createPsiClient({ apiKey: 'k', fetch: respond(429, {}) })
    await expect(client.run('https://example.com/', 'mobile')).rejects.toBeInstanceOf(
      PsiRateLimitError,
    )
  })

  it('throws a permission error carrying Google’s reason on 403', async () => {
    const body = {
      error: { code: 403, message: 'PageSpeed Insights API has not been used in project 1.' },
    }
    const client = createPsiClient({ apiKey: 'k', fetch: respond(403, body) })

    const error = await client.run('https://example.com/', 'mobile').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PsiPermissionError)
    expect((error as Error).message).toMatch(/has not been used/)
  })

  it('throws on any other failure', async () => {
    const client = createPsiClient({
      apiKey: 'k',
      fetch: respond(500, { error: { message: 'boom' } }),
    })
    await expect(client.run('https://example.com/', 'mobile')).rejects.toThrow(/500 boom/)
  })
})
