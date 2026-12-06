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

/** px for one CSS length at the reference viewport: px, vw, vh, em, rem. */
function unitPx(number: number, unit: string): number | undefined {
  switch (unit.toLowerCase()) {
    case 'px':
      return number
    case 'vw':
      return (number / 100) * REFERENCE_VIEWPORT.width
    case 'vh':
      return (number / 100) * REFERENCE_VIEWPORT.height
    case 'em':
    case 'rem':
      return number * EM
    case '':
      return number === 0 ? 0 : undefined
    default:
      return undefined
  }
}

/**
 * A CSS length in px at the reference viewport, or undefined for anything we cannot evaluate.
 * Handles plain lengths and the arithmetic `sizes` uses in practice: `calc()`, `min()`, `max()`,
 * `clamp()`, with + - * / and parentheses, e.g. `calc(100vw - 2rem)` or `min(100vw, 1200px)`.
 */
export function lengthPx(value: string): number | undefined {
  const tokens = value.toLowerCase().match(/\d*\.?\d+[a-z%]*|[a-z-]+\(|[()+\-*/,]/g)
  if (!tokens || tokens.join('').length !== value.replace(/\s+/g, '').length) return undefined
  let at = 0
  type Val = { px: number; unitless: boolean } | undefined

  const primary = (): Val => {
    const token = tokens[at++]
    if (token === undefined) return undefined
    if (token === '(' || token === 'calc(') {
      const inner = sum()
      return tokens[at++] === ')' ? inner : undefined
    }
    if (token === 'min(' || token === 'max(' || token === 'clamp(') {
      const args: number[] = []
      for (;;) {
        const arg = sum()
        if (!arg) return undefined
        args.push(arg.px)
        const next = tokens[at++]
        if (next === ')') break
        if (next !== ',') return undefined
      }
      if (token === 'min(') return { px: Math.min(...args), unitless: false }
      if (token === 'max(') return { px: Math.max(...args), unitless: false }
      if (args.length !== 3) return undefined
      return { px: Math.min(Math.max(args[0]!, args[1]!), args[2]!), unitless: false }
    }
    if (token === '-') {
      const inner = primary()
      return inner && { ...inner, px: -inner.px }
    }
    const match = /^(\d*\.?\d+)([a-z%]*)$/.exec(token)
    if (!match) return undefined
    const number = Number(match[1])
    if (!match[2]) return { px: number, unitless: true }
    const px = unitPx(number, match[2])
    return px === undefined ? undefined : { px, unitless: false }
  }
  const product = (): Val => {
    let left = primary()
    while (left && (tokens[at] === '*' || tokens[at] === '/')) {
      const op = tokens[at++]
      const right = primary()
      if (!right) return undefined
      if (op === '*') left = { px: left.px * right.px, unitless: left.unitless && right.unitless }
      else if (right.unitless && right.px !== 0)
        left = { px: left.px / right.px, unitless: left.unitless }
      else return undefined
    }
    return left
  }
  const sum = (): Val => {
    let left = product()
    while (left && (tokens[at] === '+' || tokens[at] === '-')) {
      const op = tokens[at++]
      const right = product()
      if (!right) return undefined
      left = { px: op === '+' ? left.px + right.px : left.px - right.px, unitless: false }
    }
    return left
  }

  const result = sum()
  if (!result || at !== tokens.length) return undefined
  return result.unitless ? (result.px === 0 ? 0 : undefined) : result.px
}

/** One media feature in parentheses: `(min-width: 40em)`, `(width >= 1024px)`, `(orientation: landscape)`. */
function featureMatches(feature: string): boolean | undefined {
  const inner = feature.replace(/^\(|\)$/g, '').trim()
  const colon = /^([a-z-]+)\s*:\s*(.+)$/.exec(inner)
  if (colon) {
    const [, name, raw] = colon
    if (name === 'orientation') return raw!.trim() === 'landscape'
    const px = lengthPx(raw!)
    if (px === undefined) return undefined
    const size = name!.endsWith('height') ? REFERENCE_VIEWPORT.height : REFERENCE_VIEWPORT.width
    if (name === 'min-width' || name === 'min-height') return size >= px
    if (name === 'max-width' || name === 'max-height') return size <= px
    if (name === 'width' || name === 'height') return size === px
    return undefined
  }
  const range = /^(width|height)\s*(<=|>=|<|>|=)\s*(.+)$/.exec(inner)
  if (range) {
    const [, name, op, raw] = range
    const px = lengthPx(raw!)
    if (px === undefined) return undefined
    const size = name === 'height' ? REFERENCE_VIEWPORT.height : REFERENCE_VIEWPORT.width
    return op === '<='
      ? size <= px
      : op === '>='
        ? size >= px
        : op === '<'
          ? size < px
          : op === '>'
            ? size > px
            : size === px
  }
  return undefined
}

/** Split on a keyword (`and`, `or`) outside parentheses. */
function splitKeyword(text: string, keyword: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (depth === 0 && text.startsWith(` ${keyword} `, i)) {
      parts.push(text.slice(start, i))
      start = i + keyword.length + 2
      i = start - 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim())
}

/** A media condition: features joined by `and` or `or`, `not (...)`, nested parentheses. */
function conditionMatches(condition: string): boolean | undefined {
  const text = condition.trim()
  if (text.startsWith('not ')) {
    const inner = conditionMatches(text.slice(4))
    return inner === undefined ? undefined : !inner
  }
  const ors = splitKeyword(text, 'or')
  if (ors.length > 1) {
    const results = ors.map(conditionMatches)
    return results.some((r) => r === true) ? true : results.includes(undefined) ? undefined : false
  }
  const ands = splitKeyword(text, 'and')
  if (ands.length > 1) {
    const results = ands.map(conditionMatches)
    return results.some((r) => r === false) ? false : results.includes(undefined) ? undefined : true
  }
  if (/^\(\s*\(/.test(text) || /^\((.*\s(and|or)\s.*|not .*)\)$/.test(text)) {
    return conditionMatches(text.slice(1, -1))
  }
  return text.startsWith('(') ? featureMatches(text) : undefined
}

/**
 * Does a media query list match the reference viewport? Comma-separated queries (any may match),
 * `only`, `not`, the `screen`/`all`/`print` types, and conditions of width, height and orientation
 * features joined by `and`/`or`, in both the `min-width:` and the `width >=` forms. A feature we
 * cannot evaluate (`prefers-color-scheme`, `hover`) makes its query not match, so that entry is
 * skipped and the next one decides, which is the safe direction for every caller here.
 */
export function mediaMatches(query: string): boolean {
  return splitTopLevel(query.toLowerCase()).some((one) => {
    const text = one.trim().replace(/^only\s+/, '')
    // A media type, optionally negated, optionally followed by `and <condition>`.
    const typed = /^(not\s+)?([a-z-]+)(?:\s+and\s+(.+))?$/.exec(text)
    if (typed && typed[2] !== 'not') {
      const typeMatches = typed[2] === 'all' || typed[2] === 'screen'
      const condition = typed[3] ? conditionMatches(typed[3]) : true
      if (condition === undefined) return false
      return Boolean(typed[1]) !== (typeMatches && condition)
    }
    return conditionMatches(text) === true
  })
}

/** Split a `sizes` entry into its media condition and its length, the last top-level token. */
function splitEntry(entry: string): { query: string; length: string } {
  let depth = 0
  for (let i = entry.length - 1; i >= 0; i -= 1) {
    const char = entry[i]
    if (char === ')') depth += 1
    if (char === '(') depth -= 1
    if (depth === 0 && /\s/.test(char!)) {
      return { query: entry.slice(0, i).trim(), length: entry.slice(i + 1).trim() }
    }
  }
  return { query: '', length: entry }
}

/**
 * The slot width in CSS px that `sizes` gives at the reference viewport. The first entry whose
 * media matches and whose length we can evaluate wins; with none, the HTML default of 100vw.
 * `auto` means the rendered width, which markup cannot tell us, so the declared width stands in
 * for it when there is one.
 */
export function slotWidth(sizes: string | undefined, declaredWidth?: number): number {
  for (const entry of splitTopLevel(sizes ?? '')) {
    if (/^auto$/i.test(entry)) {
      if (declaredWidth) return declaredWidth
      continue
    }
    const { query, length } = splitEntry(entry)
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
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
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
      // A srcset with no candidate the parser accepts is skipped, as the browser skips it.
      parseSrcset(source.srcset ?? '').length > 0 &&
      (!source.media || mediaMatches(source.media)) &&
      (!source.type || SUPPORTED_TYPES.has(source.type.trim().toLowerCase())),
  )
}
