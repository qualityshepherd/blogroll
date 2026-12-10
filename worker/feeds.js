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

// the feed's text, found from the feed url or a homepage that links it. code
// is the http status we ended on; moved, a permanent redirect on the way
const fetchFeed = async (url, opts) => {
  const failed = (at, r, error, moved) => ({ url: at, text: null, error, code: r.status || null, moved: moved || null })
  const r = await fetchText(url, opts)
  if (!r.ok) return failed(url, r, r.error)
  if (looksLikeFeed(r.text)) return { url: r.url, text: r.text, error: null, code: r.status, moved: r.moved || null }

  const feed = findFeedLink(r.text, r.url)
  if (!feed) return failed(url, r, 'no feed found', r.moved)
  const f = await fetchText(feed, opts)
  if (!f.ok) return failed(feed, f, f.error, r.moved)
  if (!looksLikeFeed(f.text)) return failed(feed, f, 'not a feed', r.moved || f.moved)
  return { url: f.url, text: f.text, error: null, code: f.status, moved: r.moved || f.moved || null }
}

// the posts, for the cron
export const loadFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  return { ...feed, posts: text ? parseFeed(text, { url: feed.url }) : [] }
}

// just whether it works and how many posts, for the check page. no parsing:
// a full parse of 40 feeds blows the free plan's cpu per request
export const probeFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  return { url: feed.url, count: text ? (text.match(/<(item|entry)\b/gi) || []).length : 0, error: feed.error, code: feed.code, moved: feed.moved }
}
