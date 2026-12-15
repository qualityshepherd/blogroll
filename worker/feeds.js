// Getting a blog's posts from whatever its roll entry points at: the feed,
// or a homepage that links to it.
import { parseFeed, parseFeedTitle, decodeEntities } from './feedParser.js'
import { fetchText } from './fetch.js'
import { linkTags, hasRel, webHref } from './html.js'
import { isoDate } from './utils.js'

// a feed bigger than this costs more cpu to scan for links than a run can
// spare: ~2MB scans in tens of ms, 5MB in over 100
export const MAX_FEED_BYTES = 2 * 1024 * 1024

const newest = dates => dates.filter(Boolean).sort().at(-1) || null

// post dates only: everything before the first item is the feed's own
// lastBuildDate/updated, which changes on every rebuild
const POST_DATE = /<(pubDate|published|updated|dc:date)>([^<]+)<\/\1>/gi
const scanLastPost = text => {
  const first = text.search(/<(item|entry)\b/i)
  if (first < 0) return null
  return newest([...text.slice(first).matchAll(POST_DATE)].map(m => isoDate(m[2].trim())))
}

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
  opts = { ...opts, maxBytes: MAX_FEED_BYTES }
  const r = await fetchText(url, opts)
  if (!r.ok) return failed(url, r, r.error)
  if (looksLikeFeed(r.text)) return { url: r.url, text: r.text, error: null, code: r.status, moved: r.moved || null }

  const feed = findFeedLink(r.text, r.url)
  if (!feed) return failed(url, r, 'no feed found', r.moved)
  const f = await fetchText(feed, opts)
  if (!f.ok) return failed(feed, f, f.error, r.moved)
  if (!looksLikeFeed(f.text)) return failed(feed, f, 'not a feed', r.moved || f.moved)
  // found: the feed came from a page's link, worth remembering
  return { url: f.url, text: f.text, error: null, code: f.status, moved: r.moved || f.moved || null, found: true }
}

// the newest post by date, its link made absolute. no dates, no newest
const newestPost = (posts, base) => {
  const top = posts.map(p => ({ p, date: isoDate(p.date) })).filter(x => x.date)
    .sort((a, b) => b.date.localeCompare(a.date))[0]
  const url = top && webHref(top.p.url, base)
  return { date: top?.date || null, post: url ? { title: top.p.title || '', url, date: top.date } : null }
}

// the feed's own picture: rss <image><url>, atom <logo> or <icon>. only
// what comes before the first post
export const feedImage = (text, base) => {
  const head = text.slice(0, Math.max(0, text.search(/<(item|entry)\b/i)) || text.length)
  const m = /<image\b[^>]*>[\s\S]*?<url>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/i.exec(head) ||
    /<logo>\s*([^<\s]+)/i.exec(head) || /<icon>\s*([^<\s]+)/i.exec(head)
  return (m && webHref(decodeEntities(m[1]), base)) || null
}

// the posts, for the cron, plus what the feed calls itself and its newest post
export const loadFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  const posts = text ? parseFeed(text) : []
  const newest = newestPost(posts, feed.url)
  return {
    ...feed,
    posts,
    lastPost: newest.date,
    title: text ? parseFeedTitle(text) || null : null,
    image: text ? feedImage(text, feed.url) : null,
    newestPost: newest.post
  }
}

// just whether it works and how many posts, for the check page. no parsing:
// a full parse of 40 feeds blows the free plan's cpu per request
export const probeFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  return {
    url: feed.url,
    count: text ? (text.match(/<(item|entry)\b/gi) || []).length : 0,
    lastPost: text ? scanLastPost(text) : null,
    error: feed.error,
    code: feed.code,
    moved: feed.moved
  }
}

// the first n posts' worth of a feed: enough to find the newest without
// parsing a whole archive
const firstItems = (text, n) => {
  const item = /<(item|entry)\b/gi
  for (let i = 0, m; (m = item.exec(text));) if (++i > n) return text.slice(0, m.index)
  return text
}

// just the newest post, for the live roll on a view: one request's cpu has
// to cover a whole roll of these
export const peekFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  const newest = text ? newestPost(parseFeed(firstItems(text, 20)), feed.url) : { date: null, post: null }
  return { error: feed.error, lastPost: newest.date, newestPost: newest.post }
}
