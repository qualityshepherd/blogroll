// Getting a blog's posts from whatever its roll entry points at: the feed,
// or a homepage that links to it.
import { parseFeed } from './feedParser.js'
import { fetchText } from './fetch.js'
import { linkTags, hasRel, webHref } from './html.js'

const FEED_TYPE = /^application\/(rss|atom)\+xml$/i

export const findFeedLink = (html, base) => {
  const tag = linkTags(html).find(a => hasRel(a, 'alternate') && FEED_TYPE.test((a.type || '').trim()))
  return tag ? webHref(tag.href, base) : null
}

// the first real element, past the xml prolog, stylesheets and comments
export const looksLikeFeed = text =>
  /^\s*(?:<\?[^>]*\?>\s*|<!--[\s\S]*?-->\s*)*<(?:rss|feed|rdf:RDF)\b/i.test(text || '')

const posts = r => ({ url: r.url, posts: parseFeed(r.text, { url: r.url }), error: null })

export const loadFeed = async (url, opts = {}) => {
  const r = await fetchText(url, opts)
  if (!r.ok) return { url, posts: [], error: r.error }
  if (looksLikeFeed(r.text)) return posts(r)

  const feed = findFeedLink(r.text, r.url)
  if (!feed) return { url, posts: [], error: 'no feed found' }
  const f = await fetchText(feed, opts)
  if (!f.ok) return { url: feed, posts: [], error: f.error }
  if (!looksLikeFeed(f.text)) return { url: feed, posts: [], error: 'not a feed' }
  return posts(f)
}
