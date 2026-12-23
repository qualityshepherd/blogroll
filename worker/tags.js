// Tag feeds: the newest 42 posts tagged #whatever, from any blog connected to
// the rolls that started blogroll. A ring of new rolls listing only each other
// connects to nothing and reaches nobody; one real roll listing one of them
// brings them in, and dropping it (or denying it) lets them go.
import { tagName } from './feedParser.js'
import { isDenied } from './denied.js'
import { blogsOn } from './blogroll.js'
import { headers, notFound } from './read.js'
import { bareHost, isoDate, xmlAttr } from './utils.js'
import { webHref } from './html.js'

const SHOWN = 42
// rolls first seen before this started the graph. all of them were real
export const SEEDS_BEFORE = Date.parse('2026-12-24T00:00:00Z')
// read this many of a tag's newest, then drop the unconnected and denied
const READ_LIMIT = 500

// a feed's posts as rows, one a post a tag. only posts on the blog's own site:
// a feed can't tag someone else's post
export const tagRows = (domain, posts, feedUrl, now) => posts.flatMap(post => {
  const url = webHref(post.url, feedUrl)
  if (!url || bareHost(url) !== domain || !post.tags?.length) return []
  const date = isoDate(post.date) || new Date(now).toISOString()
  return post.tags.map(tag => ({ tag, domain, post: url, title: post.title || null, date }))
})

export const saveTags = (db, rows) => rows.length
  ? db.batch(rows.map(row => db.prepare('INSERT OR IGNORE INTO tags (tag, domain, post, title, date) VALUES (?, ?, ?, ?, ?)')
    .bind(row.tag, row.domain, row.post, row.title, row.date)))
  : null

// every blog reachable from the starting rolls through rolls, any number of hops
export const connected = async (db, denied) => {
  const { results } = await db.prepare('SELECT domain, roll, added FROM blogs WHERE roll_link IS NOT NULL').all()
  const rolls = new Map(results.map(row => [row.domain, row]))
  const reached = new Set()
  const todo = results.filter(row => row.added < SEEDS_BEFORE).map(row => row.domain)
  while (todo.length) {
    const domain = todo.pop()
    if (reached.has(domain) || isDenied(domain, denied)) continue
    reached.add(domain)
    for (const entry of blogsOn(JSON.parse(rolls.get(domain)?.roll || '[]'))) todo.push(entry.domain)
  }
  return reached
}

// the tag to serve, or null for junk: what's typed has to already be a tag
const servableTag = raw => {
  const tag = String(raw || '').toLowerCase()
  return tag.length <= 64 && tag === tagName(tag) && tag ? tag : null
}

export const postsTagged = async (db, tag, denied) => {
  const [{ results }, reached] = await Promise.all([
    db.prepare('SELECT domain, post, title, date FROM tags WHERE tag = ? ORDER BY date DESC LIMIT ?').bind(tag, READ_LIMIT).all(),
    connected(db, denied)
  ])
  return results.filter(row => reached.has(row.domain)).slice(0, SHOWN)
}

const rfc822 = row => new Date(row.date).toUTCString()

const item = row => '<item>' +
  `<title>${xmlAttr(row.title || row.post)}</title>` +
  `<link>${xmlAttr(row.post)}</link>` +
  `<guid isPermaLink="true">${xmlAttr(row.post)}</guid>` +
  `<pubDate>${rfc822(row)}</pubDate>` +
  `<description>${xmlAttr(`<p>${xmlAttr(row.domain)}</p>`)}</description>` +
  '</item>'

export const tagFeed = async (db, raw, { site, denied }) => {
  const tag = servableTag(raw)
  if (!tag) return notFound()
  const posts = await postsTagged(db, tag, denied)
  return new Response('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>' +
    `<title>#${xmlAttr(tag)}</title><link>${xmlAttr(`${site}/tags/${tag}`)}</link>` +
    `<description>The newest posts tagged #${xmlAttr(tag)}, from blogs on blogrolls</description>` +
    `<atom:link href="${xmlAttr(`${site}/tags/${tag}.xml`)}" rel="self" type="application/rss+xml"/>` +
    (posts[0] ? `<lastBuildDate>${rfc822(posts[0])}</lastBuildDate>` : '') +
    posts.map(item).join('') + '</channel></rss>', { headers: headers('application/rss+xml; charset=utf-8') })
}

// nofollow: a spot in a tag feed is worth nothing to a search engine
const entry = row => {
  const post = webHref(row.post)
  if (!post) return ''
  return `<li><a href="${xmlAttr(post)}" rel="nofollow ugc">${xmlAttr(row.title || post)}</a>` +
    ` · ${xmlAttr(row.domain)} · <time>${xmlAttr(row.date.slice(0, 10))}</time></li>`
}

export const tagPage = async (db, raw, { site, denied }) => {
  const tag = servableTag(raw)
  if (!tag) return notFound()
  const posts = await postsTagged(db, tag, denied)
  const body = posts.length ? `<ul class="mentions">${posts.map(entry).join('')}</ul>` : '<p>Nothing tagged this yet.</p>'
  return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>#${xmlAttr(tag)}</title>` +
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/style.css">' +
    `<link rel="alternate" type="application/rss+xml" href="/tags/${xmlAttr(tag)}.xml">` +
    '</head><body><main class="container"><header><h1 class="logo"><a href="/">blogroll</a></h1></header>' +
    `<h2>#${xmlAttr(tag)}</h2>${body}` +
    `<p class="try">In your reader: <a href="/tags/${xmlAttr(tag)}.xml">${xmlAttr(`${site}/tags/${tag}.xml`)}</a></p>` +
    '</main></body></html>', { headers: headers('text/html; charset=utf-8') })
}
