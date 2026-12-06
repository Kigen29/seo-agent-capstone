/**
 * Which file a browser actually downloads for an `<img>`.
 *
 * `src` is only the fallback. When an image has a `srcset`, the browser picks one candidate from
 * it, using `sizes` and the screen, and when it sits in a `<picture>` a `<source>` can replace it
 * altogether. Frameworks lean on this: Next.js writes its largest candidate (3840 px wide) into
 * `src` and lets `srcset` serve every real visitor something far smaller. Weighing `src` reported
 * that 3840 px file as what the page costs, which no browser ever downloads.
 *
 * This follows the HTML selection rules for one reference screen: the crawler's own desktop
 * viewport, 1280 CSS px wide at 1x. That is deliberately the lightest common case, a phone at 3x
 * asks for more pixels than it, so an image found heavy here is heavy for everyone, and a finding
 * built on it is not overstated. Pure and deterministic, like the rest of the extractor.
 */

/** The screen the choice is made for. The crawler's Playwright viewport, at 1x. */
export const REFERENCE_VIEWPORT = { width: 1280, height: 720, dpr: 1 } as const

/** CSS px in one em, for `sizes` and media queries. The browser default; we do not read the page's CSS. */
const EM = 16

export interface SrcsetCandidate {
  url: string
  /** Width descriptor (`640w`), when given. */
  width?: number
  /** Pixel density descriptor (`2x`), when given. A candidate with neither is 1x. */
  density?: number
}

/**
 * Parse a `srcset` attribute. Follows the HTML parsing algorithm closely enough for real markup:
 * a URL is a run of non-space characters (so commas inside it, as in Cloudinary's `c_fill,w_400`,
 * stay part of it), and a trailing comma ends a candidate with no descriptor.
 */
export function parseSrcset(value: string): SrcsetCandidate[] {
  const candidates: SrcsetCandidate[] = []
  let rest = value

  for (;;) {
    rest = rest.replace(/^[\s,]+/, '')
    if (!rest) return candidates

    const urlMatch = /^\S+/.exec(rest)!
    let url = urlMatch[0]
    rest = rest.slice(url.length)

    let descriptors = ''
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '')
    } else {
      const end = rest.indexOf(',')
      descriptors = end === -1 ? rest : rest.slice(0, end)
      rest = end === -1 ? '' : rest.slice(end + 1)
    }

    const candidate: SrcsetCandidate = { url }
    let valid = true
    for (const token of descriptors.trim().split(/\s+/).filter(Boolean)) {
      const match = /^(\d+(?:\.\d+)?)([wx])$/i.exec(token)
      if (!match) {
        // A height descriptor (`h`) is allowed alongside `w` and changes nothing here.
        if (/^\d+h$/i.test(token)) continue
        valid = false
        break
      }
      const number = Number(match[1])
      if (match[2]!.toLowerCase() === 'w') candidate.width = number
      else candidate.density = number
    }
    if (valid && url) candidates.push(candidate)
  }
}

/** Split on commas that are not inside parentheses, as `sizes` lists need: `calc(a, b)` is one entry. */
function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of value) {
    if (char === '(') depth += 1
    if (char === ')') depth = Math.max(0, depth - 1)
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

/** A CSS length in px at the reference viewport, or undefined for anything we cannot evaluate. */
function lengthPx(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?|\.\d+)(px|vw|em|rem)$/i.exec(value.trim())
  if (!match) return undefined
  const number = Number(match[1])
  switch (match[2]!.toLowerCase()) {
    case 'px':
      return number
    case 'vw':
      return (number / 100) * REFERENCE_VIEWPORT.width
    default:
      return number * EM
  }
}

/**
 * Does a media query match the reference viewport? Width and orientation features, joined by
 * `and`, optionally wrapped in `screen`/`all`. Anything else (`print`, `prefers-*`, `or`, `not`)
 * is treated as not matching: an entry we cannot evaluate is skipped, and the next one decides.
 */
export function mediaMatches(query: string): boolean {
  const text = query.trim().toLowerCase()
  if (!text || text === 'all' || text === 'screen') return true
  if (/(^|\s)(not|only|print|or)(\s|$)|,/.test(text)) return false

  const parts = text.split(/\s+and\s+/)
  return parts.every((part) => {
    if (part === 'screen' || part === 'all') return true
    const feature = /^\(\s*([a-z-]+)\s*:\s*([^)]+?)\s*\)$/.exec(part)
    if (!feature) return false
    const [, name, raw] = feature
    if (name === 'orientation') return raw === 'landscape'
    const px = lengthPx(raw!)
    if (px === undefined) return false
    if (name === 'min-width') return REFERENCE_VIEWPORT.width >= px
    if (name === 'max-width') return REFERENCE_VIEWPORT.width <= px
    if (name === 'min-height') return REFERENCE_VIEWPORT.height >= px
    if (name === 'max-height') return REFERENCE_VIEWPORT.height <= px
    return false
  })
}

/**
 * The slot width in CSS px that `sizes` gives at the reference viewport. The first entry whose
 * media matches wins; with none, or `auto`, the HTML default of 100vw (for `auto` the rendered
 * width is not known from markup, so we use the declared width when there is one).
 */
export function slotWidth(sizes: string | undefined, declaredWidth?: number): number {
  for (const entry of splitTopLevel(sizes ?? '')) {
    if (/^auto$/i.test(entry)) {
      if (declaredWidth) return declaredWidth
      continue
    }
    // An entry is an optional media condition, then a length: the length is the last token.
    const split = entry.lastIndexOf(' ')
    const query = split === -1 ? '' : entry.slice(0, split)
    const length = split === -1 ? entry : entry.slice(split + 1)
    if (query && !mediaMatches(query)) continue
    const px = lengthPx(length)
    if (px !== undefined && px > 0) return px
  }
  return REFERENCE_VIEWPORT.width
}

/**
 * The candidate the browser picks: the smallest whose density covers the screen's, or the densest
 * when none does. Width descriptors become densities through the slot width; with them, `src` is
 * not a candidate. With density descriptors, `src` is the 1x candidate unless one is given.
 */
export function chooseCandidate(
  src: string | undefined,
  srcset: string | undefined,
  sizes: string | undefined,
  declaredWidth?: number,
): string | undefined {
  const candidates = srcset ? parseSrcset(srcset) : []
  if (candidates.length === 0) return src

  const byWidth = candidates.some((candidate) => candidate.width !== undefined)
  let options: { url: string; density: number }[]
  if (byWidth) {
    const slot = slotWidth(sizes, declaredWidth)
    options = candidates
      .filter((candidate) => candidate.width !== undefined)
      .map((candidate) => ({ url: candidate.url, density: candidate.width! / slot }))
  } else {
    options = candidates.map((candidate) => ({
      url: candidate.url,
      density: candidate.density ?? 1,
    }))
    if (src && !options.some((option) => option.density === 1)) {
      options.push({ url: src, density: 1 })
    }
  }

  options.sort((a, b) => a.density - b.density)
  const enough = options.find((option) => option.density >= REFERENCE_VIEWPORT.dpr)
  return (enough ?? options[options.length - 1])?.url
}

/** Image types every current browser decodes, so a `<source type>` naming one is usable. */
const SUPPORTED_TYPES = new Set([
  'image/avif',
  'image/webp',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/svg+xml',
  'image/apng',
])

/** A `<picture>` `<source>` as the extractor sees it. */
export interface PictureSource {
  srcset?: string
  sizes?: string
  media?: string
  type?: string
}

/**
 * The `<source>` a browser uses, or undefined to fall back to the `<img>`: the first one whose
 * media matches and whose type, if given, the browser can decode.
 */
export function chooseSource(sources: readonly PictureSource[]): PictureSource | undefined {
  return sources.find(
    (source) =>
      !!source.srcset?.trim() &&
      (!source.media || mediaMatches(source.media)) &&
      (!source.type || SUPPORTED_TYPES.has(source.type.trim().toLowerCase())),
  )
}
