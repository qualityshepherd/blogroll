// A mention: a post in your circle linking a page on your blog. Found in
// the feed, then checked on the real post page before it counts.
import { fetchText } from './fetch.js'
import { hrefs, webHref } from './html.js'
import { bareHost } from './utils.js'
import { urlMatchKey } from './url-normalize.js'

// a batch is one D1 query; chunked so a big first harvest isn't one giant one
const BATCH = 100

// a feed only speaks for posts on its own blog: c.com's feed can't hand us
// a post on someone else's site
export const mentionCandidates = (fromDomain, posts, target, feedUrl) => {
  const found = []
  for (const post of posts || []) {
    const fromPost = webHref(post.url, feedUrl)
    if (!fromPost || !post.content || bareHost(fromPost) !== fromDomain) continue
    const seen = new Set()
    for (const toUrl of hrefs(post.content, fromPost)) {
      const key = urlMatchKey(toUrl)
      if (bareHost(toUrl) !== target || seen.has(key)) continue
      seen.add(key)
      found.push({ fromDomain, fromPost, fromTitle: post.title || '', fromDate: post.date || null, toDomain: target, toUrl })
    }
  }
  return found
}

// a js app's post page before the js runs: next to no words, but scripts.
// a blazor blog's post page is about 60 characters of "Loading…". a tiny page
// with no js is just a tiny page
const SHELL_MAX_CHARS = 200
export const isAppShell = html => {
  const page = String(html || '')
  if (!/<script\b/i.test(page)) return false
  const words = page
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[\s\S]*?<\/head>/i, '')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return words.length < SHELL_MAX_CHARS
}

// the post itself, out of a whole page: the first <article> (the "related
// posts" after it are often articles too), else <main>. never the sidebar,
// where a blogroll widget would mention everyone on every post. null if neither
export const postBody = html => {
  const page = String(html || '')
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(page)
  if (article) return article[1]
  const main = /<main\b[^>]*>([\s\S]*)<\/main>/i.exec(page)
  if (main) return main[1]
  return null
}

// the link has to be in the real post: the marked-up post if the page has
// one, else the whole page. a page that's an empty js app can't show it, so
// the blog's own feed (on its own domain, not feedpress) speaks for it
export const verifyMention = async (mention, opts = {}) => {
  const page = await fetchText(mention.fromPost, opts)
  if (!page.ok) return { verified: false, error: page.error }
  const want = urlMatchKey(mention.toUrl)
  const post = postBody(page.text) ?? page.text
  if (hrefs(post, page.url).some(href => urlMatchKey(href) === want)) return { verified: true, error: null }
  const ownFeed = opts.feedUrl && bareHost(opts.feedUrl) === mention.fromDomain
  return { verified: Boolean(ownFeed && isAppShell(page.text)), error: null }
}

const key = mention => `${mention.fromPost}\n${mention.toUrl}`

export const knownMentions = async (db, toDomain) => {
  const { results } = await db.prepare('SELECT from_post, to_url FROM mentions WHERE to_domain = ?').bind(toDomain).all()
  const keys = new Set(results.map(row => key({ fromPost: row.from_post, toUrl: row.to_url })))
  return { has: mention => keys.has(key(mention)), add: mention => keys.add(key(mention)) }
}

// returns how many were new
export const saveMentions = async (db, mentions) => {
  let added = 0
  for (let i = 0; i < mentions.length; i += BATCH) {
    const results = await db.batch(mentions.slice(i, i + BATCH).map(mention => db.prepare(
      'INSERT OR IGNORE INTO mentions (from_domain, from_post, from_title, from_date, to_domain, to_url) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(mention.fromDomain, mention.fromPost, mention.fromTitle, mention.fromDate, mention.toDomain, mention.toUrl)))
    added += results.reduce((sum, result) => sum + (result.meta?.changes || 0), 0)
  }
  return added
}
