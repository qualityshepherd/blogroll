// Just enough html to read <link> tags and hrefs, as other people write them.
import { decodeEntities } from './feedParser.js'

// quoted attribute values may hold a >
export const tagRe = name => new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi')
// unquoted too: minified sites write rel=blogroll href=/blogroll.opml
const ATTR_RE = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g

export const attrs = tag => Object.fromEntries(
  [...tag.matchAll(ATTR_RE)].map(([, name, doubleQuoted, singleQuoted, bare]) => [name.toLowerCase(), decodeEntities(doubleQuoted ?? singleQuoted ?? bare)])
)

const uncommented = html => String(html ?? '').replace(/<!--[\s\S]*?-->/g, '')

export const linkTags = html => [...uncommented(html).matchAll(tagRe('link'))].map(([tag]) => attrs(tag))

export const hasRel = (tagAttrs, word) => (tagAttrs.rel || '').toLowerCase().split(/\s+/).includes(word)

// absolute http(s) url, or null
export const webHref = (href, base) => {
  const written = String(href ?? '').trim()
  if (!written) return null
  try {
    const url = new URL(written, base)
    return /^https?:$/.test(url.protocol) ? url.href : null
  } catch { return null }
}

// every <a href> on a page, absolute
export const hrefs = (html, base) => [...uncommented(html).matchAll(tagRe('a'))]
  .map(([tag]) => webHref(attrs(tag).href, base))
  .filter(Boolean)
