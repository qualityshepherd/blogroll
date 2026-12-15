// Getting a blog's posts from whatever its roll entry points at: the feed,
// or a homepage that links to it.
import { parseFeed, parseFeedTitle, decodeEntities } from './feedParser.js'
import { fetchText } from './fetch.js'
import { linkTags, hasRel, webHref } from './html.js'
import { isoDate } from './utils.js'

// a feed bigger than this costs more cpu to scan for links than a run can
// spare: ~2MB scans in tens of ms, 5MB in over 100. a whole archive in one
// feed gets cut to this much, from whichever end has the newest posts
export const MAX_FEED_BYTES = 2 * 1024 * 1024

// a feed cut off mid-post: keep it up to the last post that came in whole
const wholePosts = text => {
  const ends = [...text.matchAll(/<\/(item|entry)>/gi)]
  return ends.length ? text.slice(0, ends.at(-1).index + ends.at(-1)[0].length) : null
}

const firstItem = text => text.search(/<(item|entry)\b/i)
const firstDate = text => isoDate((/<(pubDate|published|updated|dc:date)>([^<]+)</i.exec(text) || [])[2]?.trim())

// a feed over the cap: its first MAX_FEED_BYTES, or for an archive that runs
// oldest first, its header and last MAX_FEED_BYTES. null if no post fits
const fitFeed = text => {
  if (text.length <= MAX_FEED_BYTES) return text
  const head = wholePosts(text.slice(0, MAX_FEED_BYTES))
  if (!head) return null
  const start = firstItem(head)
  const lastStart = Math.max(head.lastIndexOf('<item'), head.lastIndexOf('<entry'))
  const first = firstDate(head.slice(start))
  const last = firstDate(head.slice(lastStart))
  if (!(first && last && first < last)) return head
  const tail = text.slice(-MAX_FEED_BYTES)
  const from = firstItem(tail)
  const posts = from < 0 ? null : wholePosts(tail.slice(from))
  return posts ? head.slice(0, start) + posts : head
}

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
  // up to fetch's own cap, cut there rather than refused; fitFeed trims it
  opts = { ...opts, head: true }
  const r = await fetchText(url, opts)
  if (!r.ok) return failed(url, r, r.error)
  if (looksLikeFeed(r.text)) return asFeed(url, r)

  const feed = findFeedLink(r.text, r.url)
  if (!feed) return failed(url, r, 'no feed found', r.moved)
  const f = await fetchText(feed, opts)
  if (!f.ok) return failed(feed, f, f.error, r.moved)
  if (!looksLikeFeed(f.text)) return failed(feed, f, 'not a feed', r.moved || f.moved)
  // found: the feed came from a page's link, worth remembering
  return { ...asFeed(feed, f, r.moved), found: true }
}

// a feed's text, cut down to the cap if it ran past it
const asFeed = (url, f, movedBefore) => {
  const text = fitFeed(f.cut ? wholePosts(f.text) || '' : f.text) || null
  if (text === null) return { url, text: null, error: 'feed too big', code: f.status || null, moved: movedBefore || f.moved || null }
  return { url: f.url, text, error: null, code: f.status, moved: movedBefore || f.moved || null }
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

// n posts' worth of a feed, from its newest end: enough to find the newest
// without parsing a whole archive. the header stays, for the parser
const newestItems = (text, n) => {
  const starts = [...text.matchAll(/<(item|entry)\b/gi)].map(m => m.index)
  if (starts.length <= n) return text
  const first = firstDate(text.slice(starts[0]))
  const last = firstDate(text.slice(starts.at(-1)))
  return first && last && first < last
    ? text.slice(0, starts[0]) + text.slice(starts[starts.length - n])
    : text.slice(0, starts[n])
}

// just the newest post, for the live roll on a view: one request's cpu has
// to cover a whole roll of these
export const peekFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  const newest = text ? newestPost(parseFeed(newestItems(text, 20)), feed.url) : { date: null, post: null }
  return { error: feed.error, lastPost: newest.date, newestPost: newest.post }
}
