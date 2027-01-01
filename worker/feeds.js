// Getting a blog's posts from whatever its roll entry points at: the feed,
// or a homepage that links to it.
import { parseFeed, parseFeedTitle, decodeEntities, textOf } from './feedParser.js'
import { fetchText } from './fetch.js'
import { linkTags, hasRel, webHref, attrs } from './html.js'
import { isoDate } from './utils.js'
import { urlMatchKey } from './url-normalize.js'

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
  return newest([...text.slice(first).matchAll(POST_DATE)].map(([, , date]) => isoDate(date.trim())))
}

const FEED_TYPE = /^application\/(rss|atom)\+xml$/i

export const findFeedLink = (html, base) => {
  const tag = linkTags(html).find(link => hasRel(link, 'alternate') && FEED_TYPE.test((link.type || '').trim()))
  return tag ? webHref(tag.href, base) : null
}

// the first real element, past the xml prolog, stylesheets and comments
export const looksLikeFeed = text =>
  /^\s*(?:<\?[^>]*\?>\s*|<!--[\s\S]*?-->\s*)*<(?:rss|feed|rdf:RDF)\b/i.test(text || '')

// the feed's text, found from the feed url or a homepage that links it. code
// is the http status we ended on; moved, a permanent redirect on the way.
// since asks this address "changed?": unchanged if it says no
const fetchFeed = async (url, { since, ...opts } = {}) => {
  const failed = (at, response, error, moved) => ({ url: at, text: null, error, code: response.status || null, moved: moved || null })
  // up to fetch's own cap, cut there rather than refused; fitFeed trims it
  opts = { ...opts, head: true }
  const page = await fetchText(url, { ...opts, since: since?.url === url ? since : null })
  if (page.unchanged) return { url, text: null, error: null, code: 304, moved: null, unchanged: true }
  if (!page.ok) return failed(url, page, page.error)
  if (looksLikeFeed(page.text)) return asFeed(url, page)

  const feedUrl = findFeedLink(page.text, page.url)
  if (!feedUrl) return failed(url, page, 'no feed found', page.moved)
  const feed = await fetchText(feedUrl, opts)
  if (!feed.ok) return failed(feedUrl, feed, feed.error, page.moved)
  if (!looksLikeFeed(feed.text)) return failed(feedUrl, feed, 'not a feed', page.moved || feed.moved)
  // found: the feed came from a page's link, worth remembering
  return { ...asFeed(feedUrl, feed, page.moved), found: true }
}

// a feed's text, cut down to the cap if it ran past it
const asFeed = (url, response, movedBefore) => {
  const moved = movedBefore || response.moved || null
  const text = fitFeed(response.cut ? wholePosts(response.text) || '' : response.text) || null
  if (text === null) return { url, text: null, error: 'feed too big', code: response.status || null, moved }
  // how to ask this address "changed?" next time, if it said
  const since = response.validators ? { url: response.url, ...response.validators } : null
  return { url: response.url, text, error: null, code: response.status, moved, since }
}

// cut at a word, with an ellipsis, when it runs long
const HEADLINE = 80
const clip = (text, most) => {
  if (text.length <= most) return text
  const cut = text.slice(0, most)
  return `${cut.slice(0, cut.lastIndexOf(' ') > most / 2 ? cut.lastIndexOf(' ') : most).trimEnd()}…`
}

// a post's headline: its title, else its first line. a photo gets none
const firstLine = text => clip(text.split('\n')[0] || '', HEADLINE)
const headlineOf = post => post.title || firstLine(textOf(post.content))

// the newest post by date, its link made absolute. no dates, no newest
const newestPost = (posts, base) => {
  const top = posts.map(post => ({ post, date: isoDate(post.date) })).filter(dated => dated.date)
    .sort((a, b) => b.date.localeCompare(a.date))[0]
  const url = top && webHref(top.post.url, base)
  return { date: top?.date || null, post: url ? { title: headlineOf(top.post), url, date: top.date } : null }
}

// the feed's own picture: rss <image><url>, atom <logo> or <icon>. only
// what comes before the first post
export const feedImage = (text, base) => {
  const firstPost = text.search(/<(item|entry)\b/i)
  const head = firstPost > 0 ? text.slice(0, firstPost) : text
  const found = /<image\b[^>]*>[\s\S]*?<url>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/i.exec(head) ||
    /<logo>\s*([^<\s]+)/i.exec(head) || /<icon>\s*([^<\s]+)/i.exec(head)
  return (found && webHref(decodeEntities(found[1]), base)) || null
}

// the cron keeps a feed's newest this many, so it parses no further: a whole
// archive costs what any feed does
export const POSTS_KEPT = 42

// the posts, for the cron, plus what the feed calls itself and its newest post.
// unchanged: the server said nothing's new since opts.since, so no posts
export const loadFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  const posts = text ? parseFeed(newestItems(text, POSTS_KEPT)) : []
  const newest = newestPost(posts, feed.url)
  return {
    ...feed,
    posts,
    lastPost: newest.date,
    title: text ? parseFeedTitle(text) || null : null,
    home: text ? feedHome(text, feed.url) : null,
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

// count posts' worth of a feed, from its newest end: enough to find the newest
// without parsing a whole archive. the header stays, for the parser
const newestItems = (text, count) => {
  const starts = [...text.matchAll(/<(item|entry)\b/gi)].map(match => match.index)
  if (starts.length <= count) return text
  const first = firstDate(text.slice(starts[0]))
  const last = firstDate(text.slice(starts.at(-1)))
  return first && last && first < last
    ? text.slice(0, starts[0]) + text.slice(starts[starts.length - count])
    : text.slice(0, starts[count])
}

// just the newest post, for the live roll on a view: one request's cpu has
// to cover a whole roll of these
export const peekFeed = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  const newest = text ? newestPost(parseFeed(newestItems(text, 20)), feed.url) : { date: null, post: null }
  return { error: feed.error, lastPost: newest.date, newestPost: newest.post }
}

// where a feed says it lives: rss <link>, or atom's alternate link. only what
// comes before the first post
const feedHome = (text, base) => {
  const firstPost = text.search(/<(item|entry)\b/i)
  const head = firstPost > 0 ? text.slice(0, firstPost) : text
  const rss = /<link>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/i.exec(head)
  const atom = (head.match(/<link\b[^>]*>/gi) || [])
    .map(tag => attrs(tag)).find(link => link.href && (!link.rel || link.rel === 'alternate'))
  const href = rss ? decodeEntities(rss[1]) : atom?.href
  return (href && webHref(href, base)) || null
}

// the feed found from this roll entry before, while the entry is the same
// address (a lost slash, www or https doesn't make it another)
export const rememberedFeed = (row, url) => row?.feed_url && row.feed_from && urlMatchKey(row.feed_from) === urlMatchKey(url) ? row.feed_url : null

// a marked feed's first 42, as many as a blog keeps, in its own order: a ranked feed (lemmy's Active)
// puts its top story first. each keeps the feed's link, the article when the
// item carries one, and its headline. never its words: those are theirs
const MARKED_STORIES = POSTS_KEPT
export const peekMarked = async (url, opts = {}) => {
  const { text, ...feed } = await fetchFeed(url, opts)
  if (!text) return { error: feed.error || 'no feed', title: null, home: null, image: null, post: null, stories: [] }
  const starts = [...text.matchAll(/<(item|entry)\b/gi)].map(match => match.index)
  const stories = parseFeed(starts.length > MARKED_STORIES ? text.slice(0, starts[MARKED_STORIES]) : text)
    .map(post => ({
      title: headlineOf(post),
      url: webHref(post.url, feed.url),
      article: post.article ? webHref(post.article, feed.url) : null,
      date: isoDate(post.date),
      image: post.picture ? webHref(post.picture, feed.url) : null
    }))
    .filter(story => story.url)
  return {
    error: null,
    title: parseFeedTitle(text) || null,
    home: feedHome(text, feed.url),
    image: feedImage(text, feed.url),
    post: stories[0] || null,
    stories
  }
}
