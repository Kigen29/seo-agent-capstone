import { describe, expect, it } from 'vitest'
import { imageCandidates } from '../src/crawl/images.js'
import type { CrawledPage } from '../src/crawl/types.js'
import type { PageImage } from '../src/page/types.js'

const page = (url: string, images: PageImage[]): CrawledPage =>
  ({ url, finalUrl: url, status: 200, extract: { images } }) as unknown as CrawledPage

describe('imageCandidates', () => {
  it('weighs the file the browser downloads, not the src fallback', () => {
    const hero: PageImage = {
      src: '/_next/image?url=%2Fhero.jpg&w=3840&q=75',
      resolved: 'https://example.com/_next/image?url=%2Fhero.jpg&w=3840&q=75',
      fetched: 'https://example.com/_next/image?url=%2Fhero.jpg&w=1920&q=75',
      alt: 'Hero',
    }
    const logo: PageImage = { src: '/logo.png', resolved: 'https://example.com/logo.png', alt: '' }

    expect(
      imageCandidates(
        [page('https://example.com/', [hero, logo]), page('https://example.com/a', [hero])],
        10,
      ),
    ).toEqual([
      {
        url: 'https://example.com/_next/image?url=%2Fhero.jpg&w=1920&q=75',
        usedOn: ['https://example.com/', 'https://example.com/a'],
      },
      { url: 'https://example.com/logo.png', usedOn: ['https://example.com/'] },
    ])
  })
})
