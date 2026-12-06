import { describe, expect, it } from 'vitest'
import { evaluatePageSpeed } from '../src/psi/evaluate.js'
import type { PsiRun } from '../src/psi/types.js'

const AT = '2026-12-06T00:00:00.000Z'

const aRun = (overrides: Partial<PsiRun> = {}): PsiRun => ({
  url: 'https://example.com/',
  finalUrl: 'https://example.com/',
  strategy: 'mobile',
  lighthouseVersion: '13.0.1',
  score: 90,
  metrics: { lcp: 1500, tbt: 50, cls: 0.01 },
  improvements: [],
  ...overrides,
})

describe('evaluatePageSpeed', () => {
  it('reports nothing for runs in the good band', () => {
    expect(evaluatePageSpeed('s', [aRun(), aRun({ strategy: 'desktop' })], AT)).toEqual([])
  })

  it('reports a poor lab metric per device, as lab evidence that never claims to be field data', () => {
    const findings = evaluatePageSpeed(
      's',
      [aRun({ metrics: { lcp: 5200 } }), aRun({ strategy: 'desktop', metrics: { lcp: 3000 } })],
      AT,
    )

    expect(findings.map((f) => [f.id, f.severity])).toEqual([
      ['PERF-101#mobile', 'medium'],
      ['PERF-101#desktop', 'low'],
    ])
    expect(findings[0]!.evidence).toMatchObject({ source: 'psi', value: 5200, unit: 'ms' })
    expect(findings[0]!.title).toMatch(/on a phone is poor: 5\.2 s/)
    expect(findings[0]!.falsification).toMatch(/not what Google ranks on/)
  })

  it('names every slow page on a device in one finding, worst first', () => {
    const findings = evaluatePageSpeed(
      's',
      [
        aRun({ finalUrl: 'https://example.com/a', metrics: { tbt: 300 } }),
        aRun({ finalUrl: 'https://example.com/b', metrics: { tbt: 900 } }),
      ],
      AT,
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]!.affectedUrls).toEqual(['https://example.com/b', 'https://example.com/a'])
    expect(findings[0]!.falsification).toMatch(/cannot measure INP/)
  })

  it('groups one improvement across pages and devices, and drops small savings', () => {
    const blocking = {
      id: 'render-blocking-insight',
      title: 'Render blocking requests',
      savingsCls: 0,
    }
    const findings = evaluatePageSpeed(
      's',
      [
        aRun({ improvements: [{ ...blocking, savingsMs: 1400 }] }),
        aRun({
          strategy: 'desktop',
          finalUrl: 'https://example.com/about',
          improvements: [
            { ...blocking, savingsMs: 400 },
            { id: 'cache-insight', title: 'Cache', savingsMs: 120, savingsCls: 0 },
          ],
        }),
      ],
      AT,
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      id: 'PERF-110#render-blocking-insight',
      severity: 'medium',
      axis: 'performance',
      estimatedEffort: 'medium',
      affectedUrls: ['https://example.com/', 'https://example.com/about'],
    })
    expect(findings[0]!.title).toMatch(
      /about 1\.4 s of load time on phones and desktops \(lab, 2 pages\)/,
    )
  })

  it('reports a layout shift improvement by its shift, not by time', () => {
    const [finding] = evaluatePageSpeed(
      's',
      [
        aRun({
          improvements: [
            {
              id: 'cls-culprits-insight',
              title: 'Layout shift culprits',
              savingsMs: 0,
              savingsCls: 0.08,
            },
          ],
        }),
      ],
      AT,
    )
    expect(finding).toMatchObject({ severity: 'low', evidence: { unit: 'score', value: 0.08 } })
  })

  it('describes a group qualified by layout shift from its shift, not from a small time saving', () => {
    const fonts = { id: 'font-display-insight', title: 'Font display' }
    const [finding] = evaluatePageSpeed(
      's',
      [
        aRun({ improvements: [{ ...fonts, savingsMs: 250, savingsCls: 0 }] }),
        aRun({
          strategy: 'desktop',
          finalUrl: 'https://example.com/about',
          improvements: [{ ...fonts, savingsMs: 0, savingsCls: 0.12 }],
        }),
      ],
      AT,
    )

    expect(finding).toMatchObject({
      evidence: { unit: 'score', value: 0.12, url: 'https://example.com/about' },
    })
    expect(finding!.title).toMatch(/0\.12 of layout shift/)
  })

  it('says a fix can take up to 28 days to reach field data', () => {
    const [finding] = evaluatePageSpeed('s', [aRun({ metrics: { lcp: 5000 } })], AT)
    expect(finding!.falsification).toMatch(/up to 28 days/)
  })

  it('writes no em dashes', () => {
    const findings = evaluatePageSpeed(
      's',
      [
        aRun({
          metrics: { lcp: 9000, tbt: 900, cls: 0.4 },
          improvements: [{ id: 'x', title: 'X', savingsMs: 2000, savingsCls: 0 }],
        }),
      ],
      AT,
    )
    for (const f of findings) expect(`${f.title} ${f.falsification}`).not.toMatch(/\u2014/)
  })
})
