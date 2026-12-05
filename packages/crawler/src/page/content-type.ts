import type { CrawledPage } from '../crawl/types.js'

/**
 * Whether a crawled address is an HTML page.
 *
 * The crawl follows every internal link and sitemap entry, so it also fetches files that are
 * not pages: an llms.txt, a PDF, a feed. The browser still produces a document for them (plain
 * text is shown inside a <pre>), and without this check page rules read that document as a page
 * with no title, no h1, no language and no viewport. All of those findings were wrong.
 *
 * Decided by the Content-Type the server sent. A response without one is treated as HTML, as
 * browsers do when the body looks like markup, so a misconfigured server does not hide its pages.
 */
export function isHtmlPage(page: Pick<CrawledPage, 'headers'>): boolean {
  const type = page.headers['content-type']
  if (!type) return true
  return /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(type)
}
