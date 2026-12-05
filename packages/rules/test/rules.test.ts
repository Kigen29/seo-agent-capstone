import { describe, expect, it } from 'vitest'
import { runRules } from '../src/engine.js'
import { ruleById } from '../src/registry.js'
import type { Rule, RuleContext } from '../src/types.js'
import { context, html, page, u } from './context.js'

/** Run one rule in isolation and return the ids of the findings it raised. */
const fire = (id: string, ctx: RuleContext) => runRules(ctx, { rules: [ruleById(id) as Rule] })

const AI_BLOCK = `User-agent: GPTBot\nDisallow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: *\nAllow: /`
const SENSIBLE = `User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nSitemap: ${u('/sitemap.xml')}`

describe('TECH-001: robots.txt blocks a page the sitemap wants indexed', () => {
  it('fires when Googlebot is blocked from the homepage', () => {
    const findings = fire(
      'TECH-001',
      context({ pages: [page({ path: '/' })], robotsTxt: 'User-agent: *\nDisallow: /' }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('critical')
  })

  it('fires when a sitemap URL is disallowed', () => {
    const findings = fire(
      'TECH-001',
      context({
        pages: [page({ path: '/' })],
        robotsTxt: 'User-agent: *\nDisallow: /private',
        sitemapUrls: [u('/private/page')],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/private/page')])
  })

  it('stays silent when robots.txt blocks nothing important', () => {
    const findings = fire(
      'TECH-001',
      context({
        pages: [page({ path: '/' })],
        robotsTxt: 'User-agent: *\nDisallow: /admin',
        sitemapUrls: [u('/')],
      }),
    )

    expect(findings).toEqual([])
  })

  it('stays silent when there is no robots.txt at all', () => {
    expect(fire('TECH-001', context({ pages: [page({ path: '/' })] }))).toEqual([])
  })
})

describe('TECH-002: AI search crawlers blocked', () => {
  it('fires when OAI-SearchBot is disallowed', () => {
    const findings = fire(
      'TECH-002',
      context({ pages: [page({ path: '/' })], robotsTxt: AI_BLOCK }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('critical')
    expect(findings[0]?.title).toContain('OAI-SearchBot')
  })

  it('stays silent when only TRAINING crawlers are blocked', () => {
    // Blocking GPTBot but not OAI-SearchBot is correct configuration, not a finding.
    // Crying wolf here would destroy trust in the highest-severity rule we ship.
    expect(
      fire('TECH-002', context({ pages: [page({ path: '/' })], robotsTxt: SENSIBLE })),
    ).toEqual([])
  })
})

describe('TECH-003: no sitemap declared', () => {
  it('fires when robots.txt declares no sitemap', () => {
    expect(
      fire(
        'TECH-003',
        context({ pages: [page({ path: '/' })], robotsTxt: 'User-agent: *\nAllow: /' }),
      ),
    ).toHaveLength(1)
  })

  it('stays silent when a sitemap is declared', () => {
    expect(
      fire('TECH-003', context({ pages: [page({ path: '/' })], robotsTxt: SENSIBLE })),
    ).toEqual([])
  })
})

describe('TECH-004: the sitemap lists URLs that are not indexable', () => {
  it('fires on a sitemap URL that 404s', () => {
    const findings = fire(
      'TECH-004',
      context({
        pages: [page({ path: '/' }), page({ path: '/gone', status: 404 })],
        sitemapUrls: [u('/gone')],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('404')
  })

  it('fires on a sitemap URL that redirects', () => {
    const findings = fire(
      'TECH-004',
      context({
        pages: [page({ path: '/old', redirectChain: ['/old'], finalPath: '/new' })],
        sitemapUrls: [u('/old')],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('redirects')
  })

  it('stays silent when every sitemap URL is a live indexable page', () => {
    expect(
      fire('TECH-004', context({ pages: [page({ path: '/' })], sitemapUrls: [u('/')] })),
    ).toEqual([])
  })
})

describe('TECH-005: noindex on a page that is in the sitemap', () => {
  it('fires on the contradiction', () => {
    const findings = fire(
      'TECH-005',
      context({
        pages: [page({ path: '/x', html: html.noindex() })],
        sitemapUrls: [u('/x')],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('high')
  })

  it('fires when the noindex comes from the X-Robots-Tag header', () => {
    const findings = fire(
      'TECH-005',
      context({
        pages: [page({ path: '/x', xRobotsTag: 'noindex, nofollow' })],
        sitemapUrls: [u('/x')],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('stays silent on a noindexed page that is NOT in the sitemap', () => {
    // A deliberate noindex is normal. Flagging every one of them is how you get ignored.
    expect(
      fire('TECH-005', context({ pages: [page({ path: '/thanks', html: html.noindex() })] })),
    ).toEqual([])
  })
})

describe('TECH-006: missing canonical', () => {
  it('fires on an indexable page with no canonical', () => {
    expect(fire('TECH-006', context({ pages: [page({ path: '/' })] }))).toHaveLength(1)
  })

  it('stays silent when a canonical is present', () => {
    expect(
      fire('TECH-006', context({ pages: [page({ path: '/', html: html.withCanonical(u('/')) })] })),
    ).toEqual([])
  })

  it('stays silent on a noindexed page, which is not trying to rank', () => {
    expect(
      fire('TECH-006', context({ pages: [page({ path: '/x', html: html.noindex() })] })),
    ).toEqual([])
  })

  it('is fixable, but only by the agent that reads the repository', () => {
    // No static tag can fix this: every file a head-tag fixer can write to is a shared layout, and
    // one tag there gives every route the same canonical, which is worse than the missing tag
    // (ADR-0022). It became fixable when the agent could read the code and derive the canonical
    // from the route (ADR-0030), and no deterministic fixer is registered for it.
    expect(ruleById('TECH-006')?.fixable).toBe(true)
  })

  it('tells the reviewer what to check, because the trap has not gone away', () => {
    const [finding] = fire('TECH-006', context({ pages: [page({ path: '/' })] }))

    // The agent can write it now, and a person still merges it. The finding names the mistake a
    // reviewer must look for: one static tag in a shared layout.
    expect(finding?.falsification).toContain('its own URL')
    expect(finding?.falsification).toContain('shared layout')
  })
})

describe('TECH-007: canonical points at a broken page', () => {
  it('fires when the canonical target 404s', () => {
    const findings = fire(
      'TECH-007',
      context({
        pages: [
          page({ path: '/a', html: html.withCanonical(u('/gone')) }),
          page({ path: '/gone', status: 404 }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('high')
  })

  it('raises a page once when it was crawled at two addresses, and names the canonical', () => {
    // Found on a real site that redirects its apex to www: the same document arrived as two page
    // records, one per address, and each raised its own finding. Eight pages, sixteen rows.
    const canonical = html.withCanonical(u('/about-old'))
    const findings = fire(
      'TECH-007',
      context({
        pages: [
          page({ path: '/about', html: canonical }),
          page({
            path: '/about-old',
            redirectChain: ['/about-old'],
            finalPath: '/about',
            html: canonical,
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toBe(
      `${u('/about')} declares the canonical ${u('/about-old')}, which redirects to ${u('/about')}`,
    )
    // The page first, then the declared canonical: the fixer reads the origin to change from here.
    expect(findings[0]?.affectedUrls).toEqual([u('/about'), u('/about-old')])
  })

  it('stays silent when the canonical target is a live page', () => {
    expect(
      fire(
        'TECH-007',
        context({
          pages: [page({ path: '/a', html: html.withCanonical(u('/b')) }), page({ path: '/b' })],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent when the canonical points somewhere we never crawled', () => {
    // Silence is the honest answer. It might be a perfectly good page on another host,
    // and we have no evidence either way.
    expect(
      fire(
        'TECH-007',
        context({ pages: [page({ path: '/a', html: html.withCanonical('https://other.com/x') })] }),
      ),
    ).toEqual([])
  })
})

describe('TECH-023: many pages share one foreign canonical', () => {
  const home = html.withCanonical(u('/'))

  it('fires once when three different pages all name the homepage', () => {
    const findings = fire(
      'TECH-023',
      context({
        pages: [
          page({ path: '/', html: home }),
          page({ path: '/about', html: home }),
          page({ path: '/safaris', html: home }),
          page({ path: '/contact', html: home }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('critical')
    // The homepage names itself, so it is not one of the pages being told to drop out.
    expect(findings[0]?.affectedUrls).toEqual([u('/about'), u('/safaris'), u('/contact')])
    expect(findings[0]?.falsification).toMatch(/Re-fetch/)
  })

  it('stays silent on self-referencing canonicals', () => {
    expect(
      fire(
        'TECH-023',
        context({
          pages: ['/a', '/b', '/c'].map((path) =>
            page({ path, html: html.withCanonical(u(path)) }),
          ),
        }),
      ),
    ).toEqual([])
  })

  it('stays silent on two pages, which can be deliberate', () => {
    expect(
      fire(
        'TECH-023',
        context({
          pages: [
            page({ path: '/a', html: html.withCanonical(u('/main')) }),
            page({ path: '/b', html: html.withCanonical(u('/main')) }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('does not count query-string variants of the target, which are correct', () => {
    expect(
      fire(
        'TECH-023',
        context({
          pages: ['/shoes?sort=a', '/shoes?sort=b', '/shoes?page=2'].map((path) =>
            page({ path, html: html.withCanonical(u('/shoes')) }),
          ),
        }),
      ),
    ).toEqual([])
  })

  it('counts two addresses that land on the same page once', () => {
    // The apex and www addresses of one page must not add up to the threshold on their own.
    expect(
      fire(
        'TECH-023',
        context({
          pages: [
            page({ path: '/a', html: html.withCanonical(u('/')) }),
            page({
              path: '/a-old',
              finalPath: '/a',
              redirectChain: ['/a-old'],
              html: html.withCanonical(u('/')),
            }),
            page({ path: '/b', html: html.withCanonical(u('/')) }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-008 and TECH-009: redirect chains and loops', () => {
  it('TECH-008 fires on a chain of two hops', () => {
    const findings = fire(
      'TECH-008',
      context({
        pages: [page({ path: '/a', redirectChain: ['/a', '/b'], finalPath: '/c' })],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('TECH-008 stays silent on a single hop, which is normal and fine', () => {
    expect(
      fire(
        'TECH-008',
        context({ pages: [page({ path: '/a', redirectChain: ['/a'], finalPath: '/b' })] }),
      ),
    ).toEqual([])
  })

  it('TECH-009 fires on a loop, and TECH-008 does not also fire on it', () => {
    // A loop is a critical outage. Letting it also surface as a low-severity "tidy up
    // your redirects" finding would let it hide in a list of housekeeping.
    const looping = context({
      pages: [page({ path: '/a', redirectChain: ['/a', '/b', '/a'], finalPath: '/b' })],
    })

    expect(fire('TECH-009', looping)).toHaveLength(1)
    expect(fire('TECH-009', looping)[0]?.severity).toBe('critical')
    expect(fire('TECH-008', looping)).toEqual([])
  })
})

describe('TECH-010: broken internal links', () => {
  it('reports one finding per broken TARGET, not per link', () => {
    // A 404 linked from forty pages is one problem, not forty. Reporting it forty times
    // is how a findings inbox becomes something people close without reading.
    const findings = fire(
      'TECH-010',
      context({
        pages: [
          page({ path: '/', html: html.linkingTo('/gone') }),
          page({ path: '/b', html: html.linkingTo('/gone') }),
          page({ path: '/gone', status: 404 }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('2 page(s)')
  })

  it('stays silent when a broken page exists but nothing links to it', () => {
    // Not a broken LINK. That is TECH-004's job, and it is a different fix.
    expect(
      fire(
        'TECH-010',
        context({ pages: [page({ path: '/' }), page({ path: '/gone', status: 404 })] }),
      ),
    ).toEqual([])
  })
})

describe('TECH-011: duplicate titles', () => {
  it('fires when two indexable pages share a title', () => {
    const findings = fire(
      'TECH-011',
      context({
        pages: [
          page({ path: '/a', html: html.withTitle('Tiles') }),
          page({ path: '/b', html: html.withTitle('Tiles') }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toHaveLength(2)
  })

  it('ignores a duplicate title on a noindexed page', () => {
    expect(
      fire(
        'TECH-011',
        context({
          pages: [
            page({ path: '/a', html: html.withTitle('Tiles') }),
            page({
              path: '/b',
              html: '<!doctype html><html><head><title>Tiles</title><meta name="robots" content="noindex"></head><body><h1>H</h1></body></html>',
            }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-012: near-duplicate content', () => {
  it('fires on two pages with substantially the same body', () => {
    const findings = fire(
      'TECH-012',
      context({
        pages: [
          page({ path: '/a', html: html.prose(300) }),
          page({ path: '/b', html: html.prose(300) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toHaveLength(2)
  })

  it('does not flag two genuinely different articles', () => {
    const findings = fire(
      'TECH-012',
      context({
        pages: [
          page({
            path: '/a',
            html: html.doc(
              `<h1>Tiles</h1><p>${'porcelain ceramic grout screed rectified bathroom kitchen floor '.repeat(30)}</p>`,
            ),
          }),
          page({
            path: '/b',
            html: html.doc(
              `<h1>Safari</h1><p>${'wildebeest migration crater lodge guide savannah elephant camp '.repeat(30)}</p>`,
            ),
          }),
        ],
      }),
    )

    expect(findings).toEqual([])
  })

  it('does not compare thin pages, where similarity means nothing', () => {
    // "Contact us" and "About us" land close together simply because there is not enough
    // text to tell them apart. Calling that duplicate content is a confident false positive.
    expect(
      fire(
        'TECH-012',
        context({
          pages: [
            page({ path: '/contact', html: html.doc('<h1>Contact</h1><p>Call us.</p>') }),
            page({ path: '/about', html: html.doc('<h1>About</h1><p>Call us.</p>') }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-013 and TECH-014: orphans and buried pages', () => {
  it('TECH-013 fires on a page nothing links to', () => {
    const findings = fire(
      'TECH-013',
      context({
        pages: [
          page({ path: '/', html: html.linkingTo('/a') }),
          page({ path: '/a' }),
          page({ path: '/orphan' }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/orphan')])
  })

  it('TECH-013 never flags the homepage', () => {
    expect(
      fire(
        'TECH-013',
        context({ pages: [page({ path: '/', html: html.linkingTo('/a') }), page({ path: '/a' })] }),
      ),
    ).toEqual([])
  })

  it('TECH-014 fires on a page more than three clicks deep', () => {
    const findings = fire(
      'TECH-014',
      context({
        pages: [
          page({ path: '/', html: html.linkingTo('/1') }),
          page({ path: '/1', html: html.linkingTo('/2') }),
          page({ path: '/2', html: html.linkingTo('/3') }),
          page({ path: '/3', html: html.linkingTo('/4') }),
          page({ path: '/4' }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/4')])
  })
})

describe('TECH-015: mixed content', () => {
  it('fires when an HTTPS page loads a script over HTTP', () => {
    const findings = fire(
      'TECH-015',
      context({
        pages: [
          page({
            path: '/',
            html: html.doc('<h1>H</h1><script src="http://cdn.example.com/a.js"></script>'),
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('high')
  })

  it('stays silent when every resource is https', () => {
    expect(
      fire(
        'TECH-015',
        context({
          pages: [
            page({
              path: '/',
              html: html.doc('<h1>H</h1><script src="https://cdn.example.com/a.js"></script>'),
            }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent on a protocol-relative URL, which inherits https', () => {
    expect(
      fire(
        'TECH-015',
        context({
          pages: [
            page({
              path: '/',
              html: html.doc('<h1>H</h1><script src="//cdn.example.com/a.js"></script>'),
            }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-016: hreflang without a return tag', () => {
  const withHreflang = (...alternates: [string, string][]) =>
    html.doc(
      '<h1>H</h1>',
      alternates
        .map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${href}">`)
        .join(''),
    )

  it('fires when the alternate does not link back', () => {
    const findings = fire(
      'TECH-016',
      context({
        pages: [
          page({ path: '/en', html: withHreflang(['sw', u('/sw')]) }),
          page({ path: '/sw', html: html.doc('<h1>H</h1>') }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('stays silent when the annotation is reciprocal', () => {
    expect(
      fire(
        'TECH-016',
        context({
          pages: [
            page({ path: '/en', html: withHreflang(['sw', u('/sw')]) }),
            page({ path: '/sw', html: withHreflang(['en', u('/en')]) }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('matches alternates by normalised URL, so a trailing slash does not hide the bug', () => {
    // The alternate is declared as /sw/ but the page was crawled as /sw. Keying on the
    // raw URL makes the crawled page look uncrawled, and the rule goes quiet on a site
    // that genuinely has broken hreflang. A false negative, and an invisible one.
    const findings = fire(
      'TECH-016',
      context({
        pages: [
          page({ path: '/en', html: withHreflang(['sw', `${u('/sw')}?utm_source=x`]) }),
          page({ path: '/sw', html: html.doc('<h1>H</h1>') }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('stays silent when the alternate was never crawled, because we know nothing', () => {
    expect(
      fire(
        'TECH-016',
        context({
          pages: [page({ path: '/en', html: withHreflang(['fr', 'https://fr.example.org/']) })],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-017: soft 404', () => {
  it('fires on a thin page titled "Page not found" that returns 200', () => {
    const findings = fire(
      'TECH-017',
      context({
        pages: [
          page({
            path: '/missing',
            html: html.doc('<h1>Page not found</h1><p>Sorry.</p>', '<title>Page not found</title>'),
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('does NOT flag a real article about 404 pages', () => {
    // The false positive this rule exists to avoid. A 2,000-word guide titled "How to
    // design a good 404 page" is a real page, and flagging it would be embarrassing.
    expect(
      fire(
        'TECH-017',
        context({
          pages: [
            page({
              path: '/blog/404-pages',
              html: html.prose(400, 'How to design a good 404 page for your website.'),
            }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent on a page that correctly returns 404', () => {
    expect(
      fire(
        'TECH-017',
        context({
          pages: [
            page({ path: '/missing', status: 404, html: html.doc('<h1>Page not found</h1>') }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-018: client-side rendered', () => {
  it('fires when the server sends an empty shell', () => {
    const findings = fire(
      'TECH-018',
      context({
        pages: [
          page({
            path: '/',
            preJsHtml: html.doc('<div id="root"></div>'),
            html: html.prose(300),
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('reports a page once when an old address also redirects to it', () => {
    // The apex address from the sitemap and the www address from the menu are one page.
    const shell = { preJsHtml: html.doc('<div id="root"></div>'), html: html.prose(300) }
    const findings = fire(
      'TECH-018',
      context({
        pages: [
          page({ path: '/about', ...shell }),
          page({
            path: '/about-old',
            redirectChain: ['/about-old'],
            finalPath: '/about',
            ...shell,
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('/about')
  })

  it('stays silent on a server-rendered page', () => {
    const rendered = html.prose(300)

    expect(
      fire(
        'TECH-018',
        context({ pages: [page({ path: '/', preJsHtml: rendered, html: rendered })] }),
      ),
    ).toEqual([])
  })
})

describe('TECH-019 and TECH-020: headings', () => {
  it('TECH-019 fires when there is no h1', () => {
    expect(
      fire(
        'TECH-019',
        context({ pages: [page({ path: '/', html: html.doc('<h2>Only an h2</h2>') })] }),
      ),
    ).toHaveLength(1)
  })

  it('TECH-019 fires when there are two h1s', () => {
    expect(
      fire('TECH-019', context({ pages: [page({ path: '/', html: html.h1s(2) })] })),
    ).toHaveLength(1)
  })

  it('TECH-019 stays silent on exactly one h1', () => {
    expect(fire('TECH-019', context({ pages: [page({ path: '/', html: html.h1s(1) })] }))).toEqual(
      [],
    )
  })

  it('TECH-019 scores impact honestly, because multiple h1s are valid HTML5', () => {
    const finding = fire(
      'TECH-019',
      context({ pages: [page({ path: '/', html: html.h1s(2) })] }),
    )[0]

    expect(finding?.severity).toBe('low')
    expect(finding?.estimatedImpact).toBeLessThan(20)
    expect(finding?.falsification).toContain('Do not expect a ranking movement')
  })

  it('TECH-020 fires when a level is skipped', () => {
    const findings = fire(
      'TECH-020',
      context({ pages: [page({ path: '/', html: html.headings(1, 2, 4) })] }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('h2 -> h4')
    expect(findings[0]?.severity).toBe('info')
  })

  it('TECH-020 stays silent on a clean hierarchy, including going back up', () => {
    expect(
      fire(
        'TECH-020',
        context({ pages: [page({ path: '/', html: html.headings(1, 2, 3, 2, 3) })] }),
      ),
    ).toEqual([])
  })
})

describe('TECH-021: the homepage has no meta description', () => {
  const withDescription = html.doc(
    '<h1>Home</h1><p>Body.</p>',
    '<title>Home</title><meta name="description" content="A safari company in Nairobi.">',
  )

  it('fires when the homepage has no meta description', () => {
    const findings = fire('TECH-021', context({ pages: [page({ path: '/' })] }))

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/')])
    expect(findings[0]?.fixable).toBe(true)
  })

  it('stays silent when the homepage already has one', () => {
    expect(
      fire('TECH-021', context({ pages: [page({ path: '/', html: withDescription })] })),
    ).toEqual([])
  })

  it('fires when the description is present but empty or whitespace', () => {
    // content="" gives Google nothing to show, so it is no better than a missing tag.
    const blank = html.doc(
      '<h1>Home</h1>',
      '<title>Home</title><meta name="description" content="   ">',
    )
    const findings = fire('TECH-021', context({ pages: [page({ path: '/', html: blank })] }))

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/')])
  })

  it('only looks at the homepage, not a deep page missing a description', () => {
    // A deep page with no description is not this rule's business; scoping to the seed keeps the
    // finding focused and the fixer's single head edit honest.
    expect(
      fire(
        'TECH-021',
        context({
          seed: u('/'),
          pages: [page({ path: '/', html: withDescription }), page({ path: '/deep' })],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-022: client-side routes 404 at the host', () => {
  // Enough rendered text to clear compareRenders' MIN_WORDS_TO_JUDGE floor, so the shell reads
  // as CSR-only rather than as a deliberately sparse page such as a login screen.
  const shellOf = (...links: string[]) =>
    html.doc(
      `<h1>Home</h1><p>${'word '.repeat(60)}</p>` +
        links.map((path) => `<a href="${path}">link</a>`).join(''),
    )
  const emptyShell = html.doc('<div id="root"></div>')

  const vercel404 = (path: string) =>
    page({
      path,
      status: 404,
      headers: { 'x-vercel-error': 'NOT_FOUND', server: 'Vercel' },
      html: '<!doctype html><html><body>The page could not be found NOT_FOUND</body></html>',
    })

  it('fires when a CSR-only shell links to two routes that 404 at Vercel', () => {
    const findings = fire(
      'TECH-022',
      context({
        pages: [
          page({
            path: '/',
            preJsHtml: emptyShell,
            html: shellOf('/about/profile', '/admissions/apply'),
          }),
          vercel404('/about/profile'),
          vercel404('/admissions/apply'),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('critical')
    expect(findings[0]?.affectedUrls).toEqual(
      expect.arrayContaining([u('/'), u('/about/profile'), u('/admissions/apply')]),
    )
    expect(findings[0]?.falsification).toBeTruthy()
    expect(findings[0]?.falsification).toContain('200')

    const carried = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
    expect(carried.host).toBe('vercel')
    expect(carried.affectedCount).toBe(2)
  })

  it('stays silent when the same links resolve to real pages', () => {
    expect(
      fire(
        'TECH-022',
        context({
          pages: [
            page({
              path: '/',
              preJsHtml: emptyShell,
              html: shellOf('/about/profile', '/admissions/apply'),
            }),
            page({ path: '/about/profile' }),
            page({ path: '/admissions/apply' }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent on a server-rendered site whose 404s are the app, not the host', () => {
    // Two genuinely broken links on a server-rendered site is TECH-010's territory: no CSR
    // shell, and no host header on the 404, so this rule has nothing to say about it.
    expect(
      fire(
        'TECH-022',
        context({
          pages: [
            page({ path: '/', html: html.linkingTo('/a', '/b') }),
            page({ path: '/a', status: 404, html: html.doc('<h1>Not found</h1>') }),
            page({ path: '/b', status: 404, html: html.doc('<h1>Not found</h1>') }),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent with only one affected route', () => {
    expect(
      fire(
        'TECH-022',
        context({
          pages: [
            page({
              path: '/',
              preJsHtml: emptyShell,
              html: shellOf('/about/profile', '/admissions/apply'),
            }),
            vercel404('/about/profile'),
            page({ path: '/admissions/apply' }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('AGENT-001: the site has no llms.txt', () => {
  it('fires when there is no llms.txt', () => {
    const findings = fire('AGENT-001', context({ pages: [page({ path: '/' })], llmsTxt: null }))

    expect(findings).toHaveLength(1)
    expect(findings[0]?.axis).toBe('agent_readiness')
    expect(findings[0]?.fixable).toBe(true)
    expect(findings[0]?.affectedUrls[0]).toBe(u('/'))
  })

  it('states honestly that llms.txt is not a Google ranking factor (rule 8)', () => {
    const findings = fire('AGENT-001', context({ pages: [page({ path: '/' })], llmsTxt: null }))
    // The disclaimer must live in the finding itself, so the UI cannot drop it.
    expect(findings[0]?.falsification).toMatch(/Google Search ignores it/i)
  })

  it('stays silent when a non-empty llms.txt is present', () => {
    expect(
      fire(
        'AGENT-001',
        context({ pages: [page({ path: '/' })], llmsTxt: '# Site\n\n> A site.\n\n- [Home](/)' }),
      ),
    ).toEqual([])
  })

  it('treats an empty or whitespace-only llms.txt as missing', () => {
    expect(
      fire('AGENT-001', context({ pages: [page({ path: '/' })], llmsTxt: '   ' })),
    ).toHaveLength(1)
  })

  it('lists the homepage first, then the most-linked pages, for the fixer', () => {
    // The affected URLs are what the fixer turns into the llms.txt page list, so their order
    // matters: the homepage leads, then pages ranked by how many internal links point at them.
    // /popular gets two inbound links (from / and /a); /quiet gets one (from / only).
    const findings = fire(
      'AGENT-001',
      context({
        seed: u('/'),
        pages: [
          page({ path: '/', html: html.linkingTo('/popular', '/quiet') }),
          page({ path: '/a', html: html.linkingTo('/popular') }),
          page({ path: '/popular' }),
          page({ path: '/quiet' }),
        ],
      }),
    )

    const urls = findings[0]!.affectedUrls
    expect(urls[0]).toBe(u('/')) // the homepage always leads
    // /popular has two inbound links, /quiet has one, so /popular ranks ahead of /quiet.
    expect(urls.indexOf(u('/popular'))).toBeLessThan(urls.indexOf(u('/quiet')))
  })
})

describe('LOCAL-001: contact details but no LocalBusiness schema', () => {
  const ldScript = (data: unknown) =>
    `<script type="application/ld+json">${JSON.stringify(data)}</script>`

  const orgWithAddress = html.doc(
    '<h1>Acme Cafe</h1>',
    ldScript({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Acme Cafe',
      address: { '@type': 'PostalAddress', streetAddress: '1 Main St', addressLocality: 'Nairobi' },
      telephone: '+254700000000',
    }),
  )

  it('fires when the homepage shows an address but no LocalBusiness type', () => {
    const findings = fire(
      'LOCAL-001',
      context({ pages: [page({ path: '/', html: orgWithAddress })] }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.axis).toBe('local')
    expect(findings[0]?.fixable).toBe(true)
    // The evidence carries the contact data the fixer will re-type as a LocalBusiness.
    const contact = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
    expect(contact.name).toBe('Acme Cafe')
    expect(contact.telephone).toBe('+254700000000')
  })

  it('stays silent when a LocalBusiness subtype is already present', () => {
    const restaurant = html.doc(
      '<h1>Acme</h1>',
      ldScript({
        '@type': 'Restaurant',
        name: 'Acme',
        address: { '@type': 'PostalAddress', streetAddress: '1 Main St' },
      }),
    )
    expect(fire('LOCAL-001', context({ pages: [page({ path: '/', html: restaurant })] }))).toEqual(
      [],
    )
  })

  it('stays silent when the site shows no contact data, so it is not evidently local', () => {
    const saas = html.doc('<h1>SaaS</h1>', ldScript({ '@type': 'WebSite', name: 'SaaS' }))
    expect(fire('LOCAL-001', context({ pages: [page({ path: '/', html: saas })] }))).toEqual([])
  })

  it('does not treat a null address as contact data', () => {
    // typeof null === 'object', so a node with address: null must not read as evidently local.
    const nullAddress = html.doc(
      '<h1>SaaS</h1>',
      ldScript({ '@type': 'Organization', address: null }),
    )
    expect(fire('LOCAL-001', context({ pages: [page({ path: '/', html: nullAddress })] }))).toEqual(
      [],
    )
  })

  it('reads a LocalBusiness inside an @graph container', () => {
    const graph = html.doc(
      '<h1>Acme</h1>',
      ldScript({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebSite' },
          { '@type': 'LocalBusiness', name: 'Acme', telephone: '1' },
        ],
      }),
    )
    expect(fire('LOCAL-001', context({ pages: [page({ path: '/', html: graph })] }))).toEqual([])
  })
})

describe('LOCAL-002: LocalBusiness markup that does not link to the Google profile', () => {
  const ldScript = (data: unknown) =>
    `<script type="application/ld+json">${JSON.stringify(data)}</script>`

  const CID = '1234567890123456789'
  const PROFILE = `https://maps.google.com/?cid=${CID}`

  const business = (extra: Record<string, unknown> = {}) =>
    html.doc(
      '<h1>Acme Cafe</h1>',
      ldScript({
        '@context': 'https://schema.org',
        '@type': 'LocalBusiness',
        name: 'Acme Cafe',
        telephone: '+254700000000',
        ...extra,
      }),
    )

  const withProfile = (pageHtml: string, profile = { cid: CID }) => ({
    ...context({ pages: [page({ path: '/', html: pageHtml })] }),
    businessProfile: profile,
  })

  it('fires when a profile is connected and the markup does not link to it', () => {
    const findings = fire('LOCAL-002', withProfile(business()))

    expect(findings).toHaveLength(1)
    expect(findings[0]?.axis).toBe('local')
    expect(findings[0]?.fixable).toBe(true)
    // The evidence carries exactly what the fixer writes, so nothing is re-derived downstream.
    const carried = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
    expect(carried.profileUrl).toBe(PROFILE)
    expect(carried.missing).toEqual(['hasMap', 'sameAs'])
  })

  it('stays silent when no profile is connected, because the link cannot be guessed', () => {
    // A CID is not derivable from a site. Inventing one would point a client's markup at
    // whichever business happened to match their name.
    expect(fire('LOCAL-002', context({ pages: [page({ path: '/', html: business() })] }))).toEqual(
      [],
    )
  })

  it('stays silent when both links are already there', () => {
    const linked = business({ hasMap: PROFILE, sameAs: [PROFILE] })

    expect(fire('LOCAL-002', withProfile(linked))).toEqual([])
  })

  it('still fires when only one of the two is present', () => {
    const findings = fire('LOCAL-002', withProfile(business({ hasMap: PROFILE })))

    const carried = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
    expect(carried.missing).toEqual(['sameAs'])
  })

  it('does not count a link to somebody else as a link to this profile', () => {
    const wrong = business({
      hasMap: 'https://maps.google.com/?cid=999',
      sameAs: ['https://maps.google.com/?cid=999'],
    })

    const findings = fire('LOCAL-002', withProfile(wrong))

    expect(findings).toHaveLength(1)
    // Both are present and both point at the wrong business, so both are still missing as far
    // as this site is concerned. Matching on "has a hasMap at all" would call this linked.
    const carried = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
    expect(carried.missing).toEqual(['hasMap', 'sameAs'])
  })

  it('leaves a site with no LocalBusiness markup to LOCAL-001', () => {
    // Raising both would ask the user to act twice on what is one edit.
    const org = html.doc('<h1>Acme</h1>', ldScript({ '@type': 'Organization', telephone: '1' }))

    expect(fire('LOCAL-002', withProfile(org))).toEqual([])
  })

  it('tells the reader to check the profile link before merging', () => {
    // The one way this fix can be actively harmful is a profile that is not theirs, so the
    // falsification has to send them to look rather than to re-crawl.
    expect(fire('LOCAL-002', withProfile(business()))[0]?.falsification).toContain(PROFILE)
  })
})

describe('LOCAL-003: the phone shown is not the phone in the markup', () => {
  const ldScript = (data: unknown) =>
    `<script type="application/ld+json">${JSON.stringify(data)}</script>`

  const site = (body: string, telephone?: string) =>
    html.doc(
      body,
      telephone === undefined
        ? ''
        : ldScript({ '@type': 'LocalBusiness', name: 'Acme Cafe', telephone }),
    )

  it('fires when the two numbers are different', () => {
    const page1 = page({
      path: '/',
      html: site('<h1>Acme Cafe</h1><p>Call us on 0722 987 654</p>', '+254700123456'),
    })

    const findings = fire('LOCAL-003', context({ pages: [page1] }))

    expect(findings).toHaveLength(1)
    expect(findings[0]?.axis).toBe('local')
    // Not fixable: which of the two is correct is a fact only the business knows, and a fixer
    // picking one would have even odds of publishing the wrong number in machine-readable form.
    expect(findings[0]?.fixable).toBe(false)
  })

  it('treats an international and a local spelling of one number as the same number', () => {
    // +254 700 123 456 and 0700 123 456 are one number written two ways. Reporting drift here
    // would be a false positive on a site that is perfectly consistent.
    const consistent = page({
      path: '/',
      html: site('<h1>Acme</h1><p>Call 0700 123 456</p>', '+254 700 123 456'),
    })

    expect(fire('LOCAL-003', context({ pages: [consistent] }))).toEqual([])
  })

  it('stays silent when the page shows no number at all', () => {
    const quiet = page({ path: '/', html: site('<h1>Acme</h1><p>Visit us.</p>', '+254700123456') })

    expect(fire('LOCAL-003', context({ pages: [quiet] }))).toEqual([])
  })

  it('stays silent when the markup declares no telephone', () => {
    // That is LOCAL-001's territory, and raising both would double up on one edit.
    const noSchema = page({ path: '/', html: site('<h1>Acme</h1><p>Call 0722 987 654</p>') })

    expect(fire('LOCAL-003', context({ pages: [noSchema] }))).toEqual([])
  })

  it('accepts a match against any of several numbers on the page', () => {
    const many = page({
      path: '/',
      html: site('<h1>Acme</h1><p>Sales 0722 987 654. Support 0700 123 456.</p>', '+254700123456'),
    })

    expect(fire('LOCAL-003', context({ pages: [many] }))).toEqual([])
  })

  it('carries both numbers so a human can settle it', () => {
    const drifted = page({
      path: '/',
      html: site('<h1>Acme</h1><p>Call 0722 987 654</p>', '+254700123456'),
    })

    const carried = JSON.parse(
      (fire('LOCAL-003', context({ pages: [drifted] }))[0]!.evidence as { snippet: string })
        .snippet,
    )
    expect(carried.declared).toEqual(['+254700123456'])
    expect(carried.visible.join(' ')).toContain('0722 987 654')
  })
})

describe('LOCAL-004: a connected profile the site never links to', () => {
  const CID = '1234567890123456789'
  const withProfile = (pageHtml: string) => ({
    ...context({ pages: [page({ path: '/', html: pageHtml })] }),
    businessProfile: { cid: CID, placeId: 'ChIJN1t_tDeuEmsRUsoyG83frY4' },
  })

  const plain = html.doc('<h1>Acme Cafe</h1><p>Open daily.</p>')

  it('fires when neither a map nor a review link is anywhere on the page', () => {
    const findings = fire('LOCAL-004', withProfile(plain))

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('info')
    expect(findings[0]?.fixable).toBe(false)
    // The links are in the evidence, so acting on this is a copy and a paste.
    const carried = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
    expect(carried.profileUrl).toBe(`https://maps.google.com/?cid=${CID}`)
    expect(carried.reviewUrl).toContain('writereview')
  })

  it('says so when only the review link is missing', () => {
    const mapOnly = html.doc(
      '<h1>Acme</h1><iframe src="https://www.google.com/maps/embed?pb=x"></iframe>',
    )

    expect(fire('LOCAL-004', withProfile(mapOnly))[0]?.title).toContain('review link')
  })

  it('stays silent once both are present', () => {
    const linked = html.doc(
      `<h1>Acme</h1><a href="https://maps.google.com/?cid=${CID}">Find us</a>` +
        '<a href="https://search.google.com/local/writereview?placeid=ChIJ123">Review us</a>',
    )

    expect(fire('LOCAL-004', withProfile(linked))).toEqual([])
  })

  it('stays silent when no profile is connected, because there is no link to suggest', () => {
    expect(fire('LOCAL-004', context({ pages: [page({ path: '/', html: plain })] }))).toEqual([])
  })
})

describe('PROD-001 and PROD-002: product pages', () => {
  const ldScript = (data: unknown) =>
    `<script type="application/ld+json">${JSON.stringify(data)}</script>`

  const COMPLETE = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Porcelain floor tile',
    image: 'https://example.com/tile.jpg',
    offers: {
      '@type': 'Offer',
      price: '12500.00',
      priceCurrency: 'KES',
      availability: 'https://schema.org/InStock',
    },
  }

  const shop = (body: string, data?: unknown) =>
    html.doc(body, data === undefined ? '' : ldScript(data))

  /** A page that is evidently selling something, with no structured data at all. */
  const cartOnly = html.doc(
    '<h1>Porcelain floor tile</h1><p>KSh 12,500</p>' +
      '<form action="/cart/add"><button>Add to cart</button></form>',
  )

  describe('PROD-001', () => {
    it('stays silent on a product page whose markup is complete', () => {
      const complete = shop('<h1>Tile</h1><p>KSh 12,500</p>', COMPLETE)

      expect(
        fire('PROD-001', context({ pages: [page({ path: '/tile', html: complete })] })),
      ).toEqual([])
    })

    it('fires when an add-to-cart page has no Product block', () => {
      const findings = fire(
        'PROD-001',
        context({ pages: [page({ path: '/tile', html: cartOnly })] }),
      )

      expect(findings).toHaveLength(1)
      expect(findings[0]?.axis).toBe('structure')
      expect(findings[0]?.title).toContain('no Product structured data')
    })

    it('names the properties that are missing rather than saying "improve your schema"', () => {
      const thin = shop('<h1>Tile</h1>', {
        '@type': 'Product',
        name: 'Tile',
        offers: { '@type': 'Offer', price: '12500' },
      })

      const findings = fire('PROD-001', context({ pages: [page({ path: '/tile', html: thin })] }))

      const carried = JSON.parse((findings[0]!.evidence as { snippet: string }).snippet)
      expect(carried.missing).toContain('image')
      expect(carried.missing).toContain('offers.priceCurrency')
      expect(carried.missing).toContain('offers.availability')
    })

    it('accepts one complete offer among several variants', () => {
      const variants = shop('<h1>Tile</h1>', {
        '@type': 'Product',
        name: 'Tile',
        image: 'https://example.com/t.jpg',
        offers: [
          { '@type': 'Offer', price: '12500' },
          {
            '@type': 'Offer',
            price: '13500',
            priceCurrency: 'KES',
            availability: 'https://schema.org/InStock',
          },
        ],
      })

      expect(
        fire('PROD-001', context({ pages: [page({ path: '/tile', html: variants })] })),
      ).toEqual([])
    })

    it('leaves an ordinary page alone, however much it talks about products', () => {
      // No Product node, no og:type, no cart form. Firing here would report a missing price on
      // a blog post, which is how a rule teaches people to ignore it.
      const article = html.doc(
        '<h1>How to choose floor tiles</h1><p>Tiles cost from KSh 1,200.</p>',
      )

      expect(
        fire('PROD-001', context({ pages: [page({ path: '/blog/tiles', html: article })] })),
      ).toEqual([])
    })

    it('recognises a product page by og:type alone', () => {
      const og = html.doc('<h1>Tile</h1>', '<meta property="og:type" content="product">')

      expect(
        fire('PROD-001', context({ pages: [page({ path: '/tile', html: og })] })),
      ).toHaveLength(1)
    })
  })

  describe('PROD-002', () => {
    it('fires when the marked-up price is nowhere in the page text', () => {
      // The template still emits a cached price while the page shows the new one. Both halves
      // look right on their own, which is why this survives for months.
      const stale = shop('<h1>Tile</h1><p>Now KSh 9,900</p>', COMPLETE)

      const findings = fire('PROD-002', context({ pages: [page({ path: '/tile', html: stale })] }))

      expect(findings).toHaveLength(1)
      expect(findings[0]?.severity).toBe('high')
    })

    it('matches across formatting, so a thousands separator is never a mismatch', () => {
      const formatted = shop('<h1>Tile</h1><p>KSh 12,500</p>', COMPLETE)

      expect(
        fire('PROD-002', context({ pages: [page({ path: '/tile', html: formatted })] })),
      ).toEqual([])
    })

    it('stays silent when a variant picker shows one of several marked-up prices', () => {
      const variants = shop('<h1>Tile</h1><p>From KSh 12,500</p>', {
        ...COMPLETE,
        offers: [
          { '@type': 'Offer', price: '12500', priceCurrency: 'KES', availability: 'InStock' },
          { '@type': 'Offer', price: '13500', priceCurrency: 'KES', availability: 'InStock' },
        ],
      })

      expect(
        fire('PROD-002', context({ pages: [page({ path: '/tile', html: variants })] })),
      ).toEqual([])
    })

    it('leaves a page with no Product block to PROD-001', () => {
      expect(
        fire('PROD-002', context({ pages: [page({ path: '/tile', html: cartOnly })] })),
      ).toEqual([])
    })

    it('tells the reader the two innocent explanations before they change anything', () => {
      const stale = shop('<h1>Tile</h1><p>Now KSh 9,900</p>', COMPLETE)

      const [finding] = fire('PROD-002', context({ pages: [page({ path: '/tile', html: stale })] }))

      expect(finding?.falsification).toContain('image')
      expect(finding?.falsification).toContain('script')
    })
  })
})

/**
 * The rules that stopped offering a fix, and what they owe the reader instead.
 *
 * Six rules declared `fixable: true` with nothing able to honour it, so the dashboard offered a
 * button that failed (ADR-0022). Their fix is a decision rather than an edit: which of robots.txt
 * and the sitemap is wrong, which page should link to an orphan, what a broken link should point
 * at. None of those is something a parser can settle.
 *
 * Taking the button away is only half the fix. The precedent TECH-006 set is that a rule which
 * stops offering a fix has to carry the guidance the button used to imply, or it has replaced a
 * broken promise with a dead end. Each rule below is fired by its own describe block above; this
 * asserts the two properties that must hold together.
 */
describe('rules whose fix is a decision, not an edit', () => {
  it.each([
    // The fix is a judgement: which of two sources is wrong, what a broken link should point at,
    // which page should link to an orphan.
    'TECH-001',
    'TECH-008',
    'TECH-010',
    'TECH-013',
    'TECH-014',
    'TECH-016',
    // The model cannot see a picture, so alt text it wrote would be a guess from a file name.
    'AGENT-004',
  ])('%s does not offer a fix it cannot deliver', (ruleId) => {
    expect(ruleById(ruleId)?.fixable).toBe(false)
  })

  it.each([
    // These were "a decision, not an edit" only because nothing could read the per-page source:
    // the one file a fixer could write to was a shared layout, where the edit applies to every
    // route. The repository-reading agent (ADR-0030) reads the page files, so they are fixable,
    // by a model-written change that a person reviews.
    'TECH-006',
    'TECH-011',
    'TECH-019',
    'TECH-020',
    'TECH-023',
    'TECH-024',
    'TECH-025',
    'TECH-026',
    'TECH-027',
    'TECH-028',
    'TECH-032',
    'AGENT-002',
    'AGENT-003',
  ])('%s is fixable by the agent that reads the repository', (ruleId) => {
    expect(ruleById(ruleId)?.fixable).toBe(true)
  })

  it.each(['TECH-003', 'TECH-004', 'TECH-015'])(
    '%s gained a fixer, so it keeps declaring fixable',
    (ruleId) => {
      expect(ruleById(ruleId)?.fixable).toBe(true)
    },
  )
})

/**
 * The accessibility half of the agent-readiness axis (STORY-028).
 *
 * These read the same tree a screen reader does, which is not a coincidence: the accessibility
 * tree is the interface agents were handed, because it is the only machine-readable description
 * of a page's meaning the web already had. Every one of them has to stay honest that this is not
 * SEO, the same way the llms.txt rule does.
 */
describe('AGENT-002: the main landmark', () => {
  const body = (markup: string) =>
    `<!doctype html><html lang="en"><head></head><body>${markup}</body></html>`

  it('fires when nothing says where the content is', () => {
    const findings = fire(
      'AGENT-002',
      context({ pages: [page({ path: '/', html: body('<h1>Hi</h1><p>Words.</p>') })] }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('no main landmark')
  })

  it('accepts role="main" as well as the element', () => {
    // A site that used <div role="main"> before <main> was widely supported did the right thing
    // the older way, and nagging it would be wrong.
    expect(
      fire(
        'AGENT-002',
        context({ pages: [page({ path: '/', html: body('<div role="main">Words.</div>') })] }),
      ),
    ).toEqual([])
  })

  it('fires on several main landmarks, which are no better than none', () => {
    const findings = fire(
      'AGENT-002',
      context({ pages: [page({ path: '/', html: body('<main>A</main><main>B</main>') })] }),
    )

    // The page has made the claim twice and an agent still has to choose.
    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('2 main landmarks')
  })

  it('never sells it as a ranking factor', () => {
    const [finding] = fire(
      'AGENT-002',
      context({ pages: [page({ path: '/', html: body('<p>Words.</p>') })] }),
    )

    expect(finding?.falsification).toContain('not a ranking factor')
  })
})

describe('AGENT-003: the language declaration', () => {
  it('fires when html carries no lang', () => {
    const findings = fire(
      'AGENT-003',
      context({
        pages: [
          page({ path: '/', html: '<!doctype html><html><body><main>Hi</main></body></html>' }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
  })

  it('stays silent when a language is declared', () => {
    expect(fire('AGENT-003', context({ pages: [page({ path: '/' })] }))).toEqual([])
  })

  it('treats an empty lang as absent, because it declares nothing', () => {
    const findings = fire(
      'AGENT-003',
      context({
        pages: [
          page({
            path: '/',
            html: '<!doctype html><html lang=""><body><main>Hi</main></body></html>',
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
  })
})

describe('AGENT-004: images with no alt attribute', () => {
  const withImages = (markup: string) =>
    `<!doctype html><html lang="en"><body><main>${markup}</main></body></html>`

  it('fires on an image with no alt attribute at all', () => {
    const findings = fire(
      'AGENT-004',
      context({ pages: [page({ path: '/', html: withImages('<img src="/a.png">') })] }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toContain('1 image(s)')
  })

  it('stays silent on alt="", which is correct markup for a decorative image', () => {
    // The distinction the whole rule turns on. Flagging this would nag people who did exactly
    // the right thing, which is why the extractor records absent and empty separately.
    expect(
      fire(
        'AGENT-004',
        context({ pages: [page({ path: '/', html: withImages('<img src="/a.png" alt="">') })] }),
      ),
    ).toEqual([])
  })

  it('stays silent when every image is described', () => {
    expect(
      fire(
        'AGENT-004',
        context({
          pages: [page({ path: '/', html: withImages('<img src="/a.png" alt="A cat">') })],
        }),
      ),
    ).toEqual([])
  })

  it('warns the reader not to invent alt text for decorative images', () => {
    const [finding] = fire(
      'AGENT-004',
      context({ pages: [page({ path: '/', html: withImages('<img src="/a.png">') })] }),
    )

    expect(finding?.falsification).toContain('do not "fix" those by inventing text')
  })
})

/**
 * The page-level basics (onpage.ts). Each raises one finding for the site and lists the pages,
 * so the assertions are about the grouping as much as about the detection.
 */
const head = (title: string | null, description: string | null, extra = '') =>
  `${title === null ? '' : `<title>${title}</title>`}${
    description === null ? '' : `<meta name="description" content="${description}">`
  }${extra}`

const body = (words: number, links = '') =>
  `<h1>Heading</h1><p>${'word '.repeat(words)}</p>${links}`

describe('TECH-024: no title tag', () => {
  it('raises one finding listing every page without a title', () => {
    const findings = fire(
      'TECH-024',
      context({
        pages: [
          page({ path: '/a', html: html.doc(body(150), head(null, 'd')) }),
          page({ path: '/b', html: html.doc(body(150), head('  ', 'd')) }),
          page({ path: '/c', html: html.doc(body(150), head('A real title', 'd')) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toBe('2 pages have no title tag')
    expect(findings[0]?.affectedUrls).toEqual([u('/a'), u('/b')])
  })

  it('stays silent when every page has one', () => {
    expect(
      fire('TECH-024', context({ pages: [page({ path: '/', html: html.withTitle('Home') })] })),
    ).toEqual([])
  })
})

describe('TECH-025: titles too long to show in full', () => {
  it('fires above sixty characters and reports the longest as evidence', () => {
    const findings = fire(
      'TECH-025',
      context({
        pages: [
          page({ path: '/a', html: html.withTitle('x'.repeat(61)) }),
          page({ path: '/b', html: html.withTitle('y'.repeat(90)) }),
          page({ path: '/c', html: html.withTitle('z'.repeat(60)) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/a'), u('/b')])
    expect(findings[0]?.evidence).toMatchObject({ metric: 'title_length', value: 90 })
    // An estimate, and said to be one: Google cuts by width.
    expect(findings[0]?.falsification).toMatch(/estimate/)
  })
})

describe('TECH-026 and TECH-027: meta descriptions', () => {
  it('TECH-026 lists pages with no description, and leaves the homepage to TECH-021', () => {
    const findings = fire(
      'TECH-026',
      context({
        pages: [
          page({ path: '/', html: html.doc(body(150), head('Home', null)) }),
          page({ path: '/a', html: html.doc(body(150), head('A', null)) }),
          page({ path: '/b', html: html.doc(body(150), head('B', '')) }),
          page({ path: '/c', html: html.doc(body(150), head('C', 'Described.')) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/a'), u('/b')])
  })

  it('TECH-027 raises one finding per shared description, not per page', () => {
    const findings = fire(
      'TECH-027',
      context({
        pages: [
          page({ path: '/a', html: html.doc(body(150), head('A', 'Same words.')) }),
          page({ path: '/b', html: html.doc(body(150), head('B', 'Same words.')) }),
          page({ path: '/c', html: html.doc(body(150), head('C', 'Its own words.')) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/a'), u('/b')])
    expect(findings[0]?.subject).toBe('Same words.')
  })

  it('TECH-027 does not treat two missing descriptions as one shared description', () => {
    expect(
      fire(
        'TECH-027',
        context({
          pages: [
            page({ path: '/a', html: html.doc(body(150), head('A', null)) }),
            page({ path: '/b', html: html.doc(body(150), head('B', null)) }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-028: link text that says nothing', () => {
  it('counts generic internal link text, whatever its case or trailing arrow', () => {
    const findings = fire(
      'TECH-028',
      context({
        pages: [
          page({
            path: '/',
            html: html.doc(
              body(
                150,
                '<a href="/a">Click here</a><a href="/b">Read more »</a><a href="/c">Our walking tours</a>',
              ),
            ),
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toBe('2 internal links use text like "Click here"')
  })

  it('ignores external links, descriptive text, and a linked logo with no text', () => {
    expect(
      fire(
        'TECH-028',
        context({
          pages: [
            page({
              path: '/',
              html: html.doc(
                body(
                  150,
                  '<a href="https://other.example/x">here</a><a href="/a">Prices and dates</a><a href="/"><img src="/logo.png" alt="Home"></a>',
                ),
              ),
            }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-029: thin pages', () => {
  it('lists pages under a hundred words, thinnest first as evidence', () => {
    const findings = fire(
      'TECH-029',
      context({
        pages: [
          page({ path: '/a', html: html.doc(body(40)) }),
          page({ path: '/b', html: html.doc(body(12)) }),
          page({ path: '/c', html: html.doc(body(300)) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/a'), u('/b')])
    expect(findings[0]?.evidence).toMatchObject({ metric: 'word_count' })
    // Never a word target: Google says word count is not a ranking factor.
    expect(findings[0]?.falsification).toMatch(/not a ranking factor/)
  })

  it('leaves contact and login pages, soft 404s and unrendered shells to their own rules', () => {
    expect(
      fire(
        'TECH-029',
        context({
          pages: [
            page({ path: '/contact', html: html.doc(body(20)) }),
            // Found by the golden dataset: a real site spells it without the hyphen.
            page({ path: '/contactus', html: html.doc(body(20)) }),
            page({ path: '/contact-us', html: html.doc(body(20)) }),
            page({ path: '/login', html: html.doc(body(5)) }),
            // Found by the golden dataset: a 16-word admin login form reported as thin content.
            page({ path: '/admin', html: html.doc(body(16)) }),
            page({ path: '/gone', html: html.doc('<h1>404</h1><p>Page not found.</p>') }),
            page({ path: '/shell', html: html.doc('<div id="root"></div>') }),
            page({ path: '/hidden', html: html.noindex() }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-030: awkward page addresses', () => {
  it('lists paths with spaces, underscores or capitals, as information', () => {
    const findings = fire(
      'TECH-030',
      context({
        pages: [
          page({ path: '/our_tours', html: html.doc(body(150)) }),
          page({ path: '/About-Us', html: html.doc(body(150)) }),
          page({ path: '/lodges/mara%20game%20camp', html: html.doc(body(150)) }),
          page({ path: '/prices-and-dates', html: html.doc(body(150)) }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('info')
    expect(findings[0]?.affectedUrls).toEqual([
      u('/our_tours'),
      u('/About-Us'),
      u('/lodges/mara%20game%20camp'),
    ])
  })
})

describe('TECH-031: dead links to other sites', () => {
  const linking = page({ path: '/guide', html: html.doc(body(150)) })
  const outbound = (
    outcome: 'ok' | 'broken' | 'inconclusive',
    url: string,
    status: number | null,
  ) => ({ url, outcome, status, linkedFrom: [u('/guide')] })

  it('raises one finding for the links that are gone, on the pages that carry them', () => {
    const findings = fire(
      'TECH-031',
      context({
        pages: [linking, page({ path: '/other', html: html.doc(body(150)) })],
        outbound: [
          outbound('broken', 'https://old.example/report', 404),
          outbound('broken', 'https://dead-domain.example/', null),
          outbound('ok', 'https://fine.example/', 200),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toBe('2 links to other sites are dead')
    expect(findings[0]?.affectedUrls).toEqual([u('/guide')])
    expect(JSON.stringify(findings[0]?.evidence)).toContain('https://old.example/report (404)')
    expect(JSON.stringify(findings[0]?.evidence)).toContain('domain does not resolve')
  })

  it('says nothing about a site that refused the crawler or did not answer', () => {
    // Most of these links work in a browser. Reporting them would have people delete good citations.
    expect(
      fire(
        'TECH-031',
        context({
          pages: [linking],
          outbound: [
            outbound('inconclusive', 'https://blocks-bots.example/', 403),
            outbound('inconclusive', 'https://slow.example/', null),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent when the crawl did not check outbound links at all', () => {
    expect(fire('TECH-031', context({ pages: [linking] }))).toEqual([])
  })
})

describe('TECH-032: no responsive viewport tag', () => {
  const raw = (head: string) =>
    `<!doctype html><html lang="en"><head>${head}</head><body><main><h1>H</h1><p>${'word '.repeat(150)}</p></main></body></html>`

  it('lists pages whose viewport tag is missing or pinned to a fixed width', () => {
    const findings = fire(
      'TECH-032',
      context({
        pages: [
          page({ path: '/none', html: raw('') }),
          page({ path: '/fixed', html: raw('<meta name="viewport" content="width=1024">') }),
          page({
            path: '/fits',
            html: raw('<meta name="viewport" content="width=device-width, initial-scale=1">'),
          }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/none'), u('/fixed')])
  })

  it('stays silent on the standard tag, however it is spaced', () => {
    expect(
      fire(
        'TECH-032',
        context({
          pages: [
            page({
              path: '/',
              html: raw('<meta name="viewport" content="initial-scale=1,width = device-width">'),
            }),
          ],
        }),
      ),
    ).toEqual([])
  })
})

describe('TECH-033: wider than a phone screen', () => {
  const render = (path: string, contentWidth: number) => ({
    url: u(path),
    viewportWidth: 375,
    contentWidth,
    overflowPx: Math.max(0, contentWidth - 375),
  })
  const pages = ['/', '/wide', '/wider'].map((path) => page({ path, html: html.doc(body(150)) }))

  it('reports the pages that overflow, with the worst as evidence and the sample size stated', () => {
    const findings = fire(
      'TECH-033',
      context({
        pages,
        mobile: [render('/', 375), render('/wide', 600), render('/wider', 1200)],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toBe('2 of 3 pages checked on a phone-sized screen scroll sideways')
    expect(findings[0]?.affectedUrls).toEqual([u('/wide'), u('/wider')])
    expect(findings[0]?.evidence).toMatchObject({ metric: 'mobile_overflow_px', value: 825 })
  })

  it('ignores a few pixels, which is a scrollbar or rounding and not a layout problem', () => {
    expect(
      fire('TECH-033', context({ pages, mobile: [render('/', 375), render('/wide', 381)] })),
    ).toEqual([])
  })

  it('stays silent when no page was rendered at phone width', () => {
    expect(fire('TECH-033', context({ pages }))).toEqual([])
  })
})

describe('TECH-034: heavy images', () => {
  const pages = ['/', '/gallery'].map((path) => page({ path, html: html.doc(body(150)) }))
  const image = (name: string, bytes: number | null, contentType: string | null, on: string[]) => ({
    url: u(`/img/${name}`),
    bytes,
    contentType,
    usedOn: on.map((path) => u(path)),
  })

  it('reports images over 300 KB, the largest as evidence, on the pages that use them', () => {
    const findings = fire(
      'TECH-034',
      context({
        pages,
        images: [
          image('hero.jpg', 2_400_000, 'image/jpeg', ['/', '/gallery']),
          image('team.png', 600_000, 'image/png', ['/gallery']),
          image('logo.svg', 4_000, 'image/svg+xml', ['/', '/gallery']),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.title).toBe(
      '2 images are heavier than 300 KB (largest 2.3 MB, 2.9 MB in all)',
    )
    expect(findings[0]?.evidence).toMatchObject({ metric: 'largest_image_bytes', value: 2_400_000 })
    expect(findings[0]?.affectedUrls).toEqual([u('/'), u('/gallery')])
    // The cheapest fix is named when it applies, and the field data is deferred to.
    expect(findings[0]?.falsification).toMatch(/WebP or AVIF/)
    expect(findings[0]?.falsification).toMatch(/Core Web Vitals field data/)
  })

  it('is on the content axis, so it can never lower a performance score real users set', () => {
    const findings = fire(
      'TECH-034',
      context({ pages, images: [image('hero.jpg', 900_000, 'image/jpeg', ['/'])] }),
    )

    expect(findings[0]?.axis).toBe('content')
  })

  it('does not guess at an image whose server did not declare a size', () => {
    expect(
      fire(
        'TECH-034',
        context({
          pages,
          images: [
            image('unknown.jpg', null, null, ['/']),
            image('small.webp', 80_000, 'image/webp', ['/']),
          ],
        }),
      ),
    ).toEqual([])
  })

  it('stays silent when the crawl did not measure images', () => {
    expect(fire('TECH-034', context({ pages }))).toEqual([])
  })
})

describe('findings the golden dataset corrected', () => {
  it('TECH-013 does not call a page that answers 404 an orphan', () => {
    // A sitemap URL that does not exist is the sitemap rule's finding. "Link to it" is wrong advice.
    const findings = fire(
      'TECH-013',
      context({
        pages: [
          page({ path: '/', html: html.linkingTo('/a') }),
          page({ path: '/a' }),
          page({ path: '/real-orphan' }),
          page({ path: '/dead', status: 404 }),
        ],
        sitemapUrls: [u('/'), u('/a'), u('/real-orphan'), u('/dead')],
      }),
    )

    expect(findings.map((finding) => finding.affectedUrls[0])).toEqual([u('/real-orphan')])
  })

  it('AGENT-001 proposes only pages that exist for the llms.txt it would write', () => {
    // These URLs become the body of the generated file. Dead ones must never be in it.
    const findings = fire(
      'AGENT-001',
      context({
        pages: [
          page({ path: '/', html: html.linkingTo('/dead-one', '/dead-two', '/alive') }),
          page({ path: '/alive' }),
          page({ path: '/dead-one', status: 404 }),
          page({ path: '/dead-two', status: 404 }),
          page({ path: '/hidden', html: html.noindex() }),
        ],
      }),
    )

    expect(findings).toHaveLength(1)
    expect(findings[0]?.affectedUrls).toEqual([u('/'), u('/alive')])
  })
})

describe('files that are not HTML pages', () => {
  // How Chrome shows a text/plain response: the crawl reads this, not the file itself.
  const asChromeShowsText = (text: string) =>
    `<html><head><meta name="color-scheme" content="light dark"></head><body><pre style="word-wrap: break-word; white-space: pre-wrap;">${text}</pre></body></html>`
  const llmsTxt = page({
    path: '/llms.txt',
    headers: { 'content-type': 'text/plain; charset=utf-8' },
    html: asChromeShowsText('# Example\n\n> A site.\n\n- [About](https://example.com/about)'),
  })

  it('raises no page finding about an llms.txt the crawl followed a link to', () => {
    // It has no title, h1, language, viewport, canonical, main landmark or description, and
    // should not: it is a text file. Each of those used to be a finding against it.
    const findings = runRules(context({ pages: [page({ path: '/' }), llmsTxt] }))
    expect(findings.filter((finding) => finding.affectedUrls.includes(u('/llms.txt')))).toEqual([])
  })

  it('still reads a page whose server sent no content type as HTML', () => {
    const untyped = page({ path: '/', html: html.doc('<h2>Only an h2</h2>') })
    expect(untyped.headers['content-type']).toBeUndefined()
    expect(fire('TECH-019', context({ pages: [untyped] }))).toHaveLength(1)
  })

  it('reads application/xhtml+xml as HTML', () => {
    const xhtml = page({
      path: '/',
      headers: { 'content-type': 'application/xhtml+xml' },
      html: html.doc('<h2>Only an h2</h2>'),
    })
    expect(fire('TECH-019', context({ pages: [xhtml] }))).toHaveLength(1)
  })
})
