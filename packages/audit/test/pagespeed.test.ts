import type { CrawledPage } from '@seo/crawler'
import { describe, expect, it, vi } from 'vitest'
import { labPages, measureLab } from '../src/pagespeed.js'

/**
 * The lab step must never fail an audit, and must never let a missing run read as a fast page.
 * A mocked fetch, because what is under test is how we pick pages and read PageSpeed Insights'
 * answers, not Lighthouse.
 */

const AT = '2026-12-06T00:00:00.000Z'

const page = (url: string, overrides: Partial<CrawledPage> = {}): CrawledPage =>
  ({
    url,
    finalUrl: url,
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    redirectChain: [],
    depth: 1,
    fetchedAt: AT,
    preJsHtml: '',
    renderedHtml: '',
    extract: { metaRobots: { index: true, follow: true } } as CrawledPage['extract'],
    render: {} as CrawledPage['render'],
    ...overrides,
  }) as CrawledPage

const psiBody = (url: string, lcp: number) => ({
  lighthouseResult: {
    finalUrl: url,
    lighthouseVersion: '13.0.1',
    categories: { performance: { score: lcp > 4000 ? 0.48 : 0.95 } },
    audits: { 'largest-contentful-paint': { numericValue: lcp } },
  },
})

/** Answers each request by strategy: a slow phone, a fast desktop. */
const psiFetch = () =>
  vi.fn(async (input: string | URL | Request) => {
    const params = new URL(String(input)).searchParams
    const url = params.get('url')!
    const body = psiBody(url, params.get('strategy') === 'mobile' ? 5200 : 1400)
    return {
      status: 200,
      ok: true,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as Response
  })

const failing = (status: number) =>
  vi.fn().mockResolvedValue({
    status,
    ok: false,
    json: async () => ({}),
    text: async () => '{}',
  } as Response)

describe('labPages', () => {
  it('takes the homepage and the shallowest indexable HTML pages, in a stable order', () => {
    const pages = [
      page('https://example.com/blog/a/b'),
      page('https://example.com/contact'),
      page('https://example.com/'),
      page('https://example.com/about'),
      page('https://example.com/private', {
        extract: { metaRobots: { index: false, follow: true } } as CrawledPage['extract'],
      }),
      page('https://example.com/a.pdf', { headers: { 'content-type': 'application/pdf' } }),
      page('https://example.com/gone', { status: 404 }),
    ]

    expect(labPages(pages, 'https://example.com/')).toEqual([
      'https://example.com/',
      'https://example.com/about',
      'https://example.com/contact',
    ])
  })

  it('keeps the homepage first when the seed redirects somewhere deep', () => {
    const pages = [
      page('https://example.com/', { finalUrl: 'https://example.com/en/home/welcome' }),
      page('https://example.com/a'),
      page('https://example.com/b'),
      page('https://example.com/c'),
    ]

    expect(labPages(pages, 'https://example.com')).toEqual([
      'https://example.com/en/home/welcome',
      'https://example.com/a',
      'https://example.com/b',
    ])
  })

  it('leaves out a page an X-Robots-Tag header keeps out of the index', () => {
    const pages = [
      page('https://example.com/'),
      page('https://example.com/draft', { xRobotsTag: 'noindex, nofollow' }),
      page('https://example.com/print', {
        headers: { 'content-type': 'text/html', 'x-robots-tag': 'none' },
      }),
    ]

    expect(labPages(pages, 'https://example.com/')).toEqual(['https://example.com/'])
  })
})

describe('measureLab', () => {
  it('runs nothing and says how to switch it on when there is no key', async () => {
    const fetch = psiFetch()
    const result = await measureLab('s', ['https://example.com/'], undefined, AT, fetch)

    expect(fetch).not.toHaveBeenCalled()
    expect(result.findings).toEqual([])
    expect(result.note).toMatch(/GOOGLE_PSI_API_KEY/)
  })

  it('runs every page as a phone and as a desktop, and reports only what is slow', async () => {
    const fetch = psiFetch()
    const result = await measureLab(
      's',
      ['https://example.com/', 'https://example.com/about'],
      'k',
      AT,
      fetch,
    )

    expect(fetch).toHaveBeenCalledTimes(4)
    expect(result.runs).toHaveLength(4)
    expect(result.findings.map((f) => f.id)).toEqual(['PERF-101#mobile'])
    expect(result.note).toBe(
      'Lab diagnostics (PageSpeed Insights, Lighthouse 13.0.1) on 2 pages: the homepage scores 48 on a ' +
        'phone and 95 on a desktop. Lab results point to causes and are not part of the score.',
    )
  })

  it('says the key is refused when PageSpeed Insights answers 403', async () => {
    const result = await measureLab('s', ['https://example.com/'], 'k', AT, failing(403))
    expect(result.findings).toEqual([])
    expect(result.note).toMatch(/not allowed to call PageSpeed Insights/)
  })

  it('says the quota is spent when PageSpeed Insights answers 429', async () => {
    const result = await measureLab('s', ['https://example.com/'], 'k', AT, failing(429))
    expect(result.note).toMatch(/rate-limited/)
  })

  it('reports the runs that worked and counts the ones that failed', async () => {
    const good = psiFetch()
    const fetch = vi.fn(async (input: string | URL | Request) =>
      new URL(String(input)).searchParams.get('strategy') === 'desktop'
        ? failing(500)()
        : good(input),
    )
    const result = await measureLab('s', ['https://example.com/'], 'k', AT, fetch)

    expect(result.runs).toHaveLength(1)
    expect(result.note).toMatch(/scores 48 on a phone, 1 of 2 runs failed\./)
  })

  it('attempts nothing when there are no pages', async () => {
    expect(await measureLab('s', [], 'k', AT, psiFetch())).toEqual({
      findings: [],
      runs: [],
      note: '',
    })
  })
})
