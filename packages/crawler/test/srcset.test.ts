import { describe, expect, it } from 'vitest'
import { extractPage } from '../src/page/extract.js'
import {
  chooseCandidate,
  chooseSource,
  mediaMatches,
  parseSrcset,
  slotWidth,
} from '../src/page/srcset.js'

/**
 * Which file a browser downloads for an image. The reference screen is the crawler's desktop
 * viewport, 1280 CSS px at 1x, so every expectation below is "what Chrome at 1280 px fetches".
 */

/** What next/image writes for a full-width image: srcset across device sizes, src at the largest. */
const next = (w: number) => `/_next/image?url=%2Fhero.jpg&w=${w}&q=75`
const NEXT_SRCSET = [640, 750, 828, 1080, 1200, 1920, 2048, 3840]
  .map((w) => `${next(w)} ${w}w`)
  .join(', ')

describe('parseSrcset', () => {
  it('reads width and density descriptors', () => {
    expect(parseSrcset('a.jpg 640w, b.jpg 1280w')).toEqual([
      { url: 'a.jpg', width: 640 },
      { url: 'b.jpg', width: 1280 },
    ])
    expect(parseSrcset('a.jpg, b.jpg 2x')).toEqual([{ url: 'a.jpg' }, { url: 'b.jpg', density: 2 }])
  })

  it('keeps commas that are part of a URL', () => {
    expect(parseSrcset('https://cdn.example/c_fill,w_400/a.jpg 400w, /b.jpg 800w')).toEqual([
      { url: 'https://cdn.example/c_fill,w_400/a.jpg', width: 400 },
      { url: '/b.jpg', width: 800 },
    ])
  })

  it('drops a candidate with a descriptor it cannot read', () => {
    expect(parseSrcset('a.jpg 640w, b.jpg big, c.jpg 1x')).toEqual([
      { url: 'a.jpg', width: 640 },
      { url: 'c.jpg', density: 1 },
    ])
  })
})

describe('mediaMatches and slotWidth at 1280 px', () => {
  it('evaluates width queries joined by and', () => {
    expect(mediaMatches('(min-width: 1024px)')).toBe(true)
    expect(mediaMatches('(max-width: 768px)')).toBe(false)
    expect(mediaMatches('screen and (min-width: 40em) and (max-width: 1440px)')).toBe(true)
    expect(mediaMatches('(prefers-color-scheme: dark)')).toBe(false)
    expect(mediaMatches('print')).toBe(false)
  })

  it('evaluates query lists, only, not, or, and range syntax', () => {
    expect(mediaMatches('print, (min-width: 1024px)')).toBe(true)
    expect(mediaMatches('only screen and (min-width: 1024px)')).toBe(true)
    expect(mediaMatches('not print')).toBe(true)
    expect(mediaMatches('not all and (max-width: 600px)')).toBe(true)
    expect(mediaMatches('not (max-width: 600px)')).toBe(true)
    expect(mediaMatches('(max-width: 600px) or (min-width: 1200px)')).toBe(true)
    expect(mediaMatches('(width >= 1024px)')).toBe(true)
    expect(mediaMatches('(width < 768px)')).toBe(false)
    expect(mediaMatches('(hover: hover) and (min-width: 1024px)')).toBe(false)
  })

  it('evaluates calc, min, max and clamp in sizes', () => {
    expect(slotWidth('calc(100vw - 2rem)')).toBe(1248)
    expect(slotWidth('(min-width: 1024px) calc((100vw - 64px) / 3), 100vw')).toBeCloseTo(405.33)
    expect(slotWidth('min(100vw, 1200px)')).toBe(1200)
    expect(slotWidth('clamp(300px, 50vw, 600px)')).toBe(600)
    expect(slotWidth('calc(100vw - )')).toBe(1280)
  })

  it('takes the first matching sizes entry, defaulting to the viewport width', () => {
    expect(slotWidth('(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw')).toBeCloseTo(422.4)
    expect(slotWidth('(min-width: 1024px) 600px, 100vw')).toBe(600)
    expect(slotWidth(undefined)).toBe(1280)
    expect(slotWidth('auto', 300)).toBe(300)
  })
})

describe('chooseCandidate', () => {
  it('ignores src when srcset has width descriptors, and picks the smallest that fills the slot', () => {
    expect(chooseCandidate(next(3840), NEXT_SRCSET, '100vw')).toBe(next(1920))
    expect(chooseCandidate(next(3840), NEXT_SRCSET, '(min-width: 1024px) 33vw, 100vw')).toBe(
      next(640),
    )
  })

  it('falls back to the widest candidate when none fills the slot', () => {
    expect(chooseCandidate('/x.jpg', '/a.jpg 300w, /b.jpg 600w', '100vw')).toBe('/b.jpg')
  })

  it('picks 1x from density descriptors, counting src as 1x when none is given', () => {
    expect(chooseCandidate('/a.jpg', '/a@2x.jpg 2x', undefined)).toBe('/a.jpg')
    expect(chooseCandidate('/a.jpg', '/a-1x.jpg 1x, /a@2x.jpg 2x', undefined)).toBe('/a-1x.jpg')
  })

  it('is src when there is no usable srcset', () => {
    expect(chooseCandidate('/a.jpg', undefined, undefined)).toBe('/a.jpg')
    expect(chooseCandidate('/a.jpg', '  ', undefined)).toBe('/a.jpg')
  })
})

describe('chooseSource', () => {
  it('skips a source whose srcset has no usable candidate', () => {
    expect(
      chooseSource([{ srcset: 'a.jpg bogus' }, { srcset: '/b.bmp', type: 'image/bmp' }]),
    ).toEqual({ srcset: '/b.bmp', type: 'image/bmp' })
  })

  it('takes the first source whose media matches and whose type is decodable', () => {
    expect(
      chooseSource([
        { srcset: '/a.jxl', type: 'image/jxl' },
        { srcset: '/mobile.avif', type: 'image/avif', media: '(max-width: 600px)' },
        { srcset: '/desktop.avif', type: 'image/avif' },
        { srcset: '/desktop.webp', type: 'image/webp' },
      ]),
    ).toEqual({ srcset: '/desktop.avif', type: 'image/avif' })
  })
})

describe('extractPage: the image a browser downloads', () => {
  const extract = (body: string) =>
    extractPage(`<html><body>${body}</body></html>`, 'https://example.com/page').images

  it('is the srcset choice, not the Next.js src fallback', () => {
    const [image] = extract(
      `<img alt="Tiles" src="${next(3840)}" srcset="${NEXT_SRCSET}" sizes="100vw">`,
    )
    expect(image).toMatchObject({
      src: next(3840),
      fetched: `https://example.com${next(1920)}`,
      sizes: '100vw',
    })
  })

  it('is the chosen <picture> source', () => {
    const [image] = extract(
      `<picture>
         <source type="image/avif" srcset="/hero-800.avif 800w, /hero-1600.avif 1600w" sizes="50vw">
         <source type="image/webp" srcset="/hero.webp">
         <img src="/hero.jpg" alt="Hero">
       </picture>`,
    )
    expect(image).toMatchObject({ src: '/hero.jpg', fetched: 'https://example.com/hero-800.avif' })
  })

  it('resolves against <base href>', () => {
    const [image] = extractPage(
      '<html><head><base href="https://cdn.example.net/assets/"></head><body>' +
        '<img src="hero.jpg" srcset="hero-640.jpg 640w, hero-1280.jpg 1280w" alt="">' +
        '</body></html>',
      'https://example.com/page',
    ).images
    expect(image?.fetched).toBe('https://cdn.example.net/assets/hero-1280.jpg')
  })

  it('reports an http srcset candidate as the image resource, for mixed content', () => {
    const page = extractPage(
      '<html><body><img src="https://example.com/a.jpg" srcset="http://example.com/a-1x.jpg 1x" alt=""></body></html>',
      'https://example.com/page',
    )
    expect(page.resources.find((r) => r.type === 'image')?.resolved).toBe(
      'http://example.com/a-1x.jpg',
    )
  })

  it('is src for a plain image', () => {
    const [image] = extract('<img src="/plain.png" alt="">')
    expect(image?.fetched).toBe('https://example.com/plain.png')
  })

  it('keeps an image that only has a srcset', () => {
    const [image] = extract('<img srcset="/a.jpg 1x, /a@2x.jpg 2x" alt="A">')
    expect(image).toMatchObject({ src: '/a.jpg', fetched: 'https://example.com/a.jpg' })
  })
})
