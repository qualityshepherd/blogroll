// Just enough html to read <link> tags and hrefs, as other people write them.
import { decodeEntities } from './feedParser.js'

// quoted attribute values may hold a >
export const tagRe = name => new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi')
// unquoted too: minified sites write rel=blogroll href=/blogroll.opml
const ATTR_RE = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g

export const attrs = tag => Object.fromEntries(
  [...tag.matchAll(ATTR_RE)].map(([, k, dq, sq, bare]) => [k.toLowerCase(), decodeEntities(dq ?? sq ?? bare)])
)

const uncommented = html => String(html ?? '').replace(/<!--[\s\S]*?-->/g, '')

export const linkTags = html => [...uncommented(html).matchAll(tagRe('link'))].map(([tag]) => attrs(tag))

export const hasRel = (a, word) => (a.rel || '').toLowerCase().split(/\s+/).includes(word)

// absolute http(s) url, or null
export const webHref = (href, base) => {
  try {
    const url = new URL(String(href ?? '').trim(), base)
    return String(href ?? '').trim() && /^https?:$/.test(url.protocol) ? url.href : null
  } catch { return null }
}

// every <a href> on a page, absolute
export const hrefs = (html, base) => [...uncommented(html).matchAll(tagRe('a'))]
  .map(([tag]) => webHref(attrs(tag).href, base))
  .filter(Boolean)
