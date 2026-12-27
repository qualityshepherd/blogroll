// Reader: a key on the roll tag turns on a reader for its owner. The blogs on
// the roll and past it (the overflow) keep their newest posts, words and all.
import { webHref } from './html.js'
import { bareHost, isoDate, xmlAttr } from './utils.js'
import { blogsOn } from './blogroll.js'
import { isDenied } from './denied.js'
import { servable, headers, notFound } from './read.js'

export const POSTS_KEPT = 4
// a post bigger than this is kept as a title and a link: click through
const MAX_CONTENT = 200000

// a feed's newest posts on its own site, newest first, as rows
export const postRows = (domain, posts, feedUrl, now) => posts.flatMap(post => {
  const url = webHref(post.url, feedUrl)
  if (!url || bareHost(url) !== domain) return []
  const content = post.content && post.content.length <= MAX_CONTENT ? post.content : null
  return [{ domain, url, title: post.title || null, date: isoDate(post.date) || new Date(now).toISOString(), content }]
}).slice(0, POSTS_KEPT)

// the kept posts become these: older ones go, and one already kept is only
// written again if it changed, so a feed read again costs no writes
export const savePosts = (db, domain, rows) => {
  if (!rows.length) return null
  return db.batch([
    db.prepare(`DELETE FROM posts WHERE domain = ? AND url NOT IN (${rows.map(() => '?').join(',')})`).bind(domain, ...rows.map(row => row.url)),
    ...rows.map(row => db.prepare('INSERT INTO posts (domain, url, title, date, content) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (domain, url) DO UPDATE SET title = excluded.title, date = excluded.date, content = excluded.content ' +
      'WHERE posts.title IS NOT excluded.title OR posts.date != excluded.date OR posts.content IS NOT excluded.content')
      .bind(row.domain, row.url, row.title, row.date, row.content))
  ])
}

// the private feed: /reader/<domain>/<signature>.xml. the signature is your
// phrase's key signing reader:<domain>, so the same phrase makes the same
// address on every device, and a new key on the tag kills every old one
const SIGNATURE_RE = /^[A-Za-z0-9_-]{86}$/
const fromBase64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

export const signedBy = async (key, domain, signature) => {
  if (!key || !SIGNATURE_RE.test(signature)) return false
  try {
    const publicKey = await crypto.subtle.importKey('raw', fromBase64url(key.replace(/^ed25519:/, '')), { name: 'Ed25519' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, fromBase64url(signature), new TextEncoder().encode(`reader:${domain}`))
  } catch { return false }
}

const SHOWN = 42
// D1 takes at most 100 values a query; a roll and its overflow can be 242
const IN_BATCH = 90

const newestOf = async (db, domains) => {
  const posts = []
  for (let i = 0; i < domains.length; i += IN_BATCH) {
    const batch = domains.slice(i, i + IN_BATCH)
    const { results } = await db.prepare(`SELECT domain, url, title, date, content FROM posts WHERE domain IN (${batch.map(() => '?').join(',')}) ORDER BY date DESC LIMIT ?`)
      .bind(...batch, SHOWN).all()
    posts.push(...results)
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date)).slice(0, SHOWN)
}

const item = (post, names) => '<item>' +
  `<title>${xmlAttr(post.title || post.url)}</title>` +
  `<link>${xmlAttr(post.url)}</link>` +
  `<guid isPermaLink="true">${xmlAttr(post.url)}</guid>` +
  `<pubDate>${new Date(post.date).toUTCString()}</pubDate>` +
  `<source url="${xmlAttr(`https://${post.domain}/`)}">${xmlAttr(names.get(post.domain) || post.domain)}</source>` +
  (post.content ? `<content:encoded>${xmlAttr(post.content)}</content:encoded>` : '') +
  '</item>'

// a short stay: a new key on the tag should kill an old address soon
const MAX_AGE = 300

// the posts behind a signed address, or the response that says why not
const signedPosts = async (db, raw, signature, denied) => {
  const domain = servable(raw, denied)
  if (!domain) return { refused: notFound() }
  const row = await db.prepare('SELECT registered, roll_link, roll, reader_key, overflow FROM blogs WHERE domain = ?').bind(domain).first()
  if (!row?.registered || !row.roll_link || !row.reader_key) return { refused: notFound() }
  if (!await signedBy(row.reader_key, domain, signature)) return { refused: new Response('wrong signature', { status: 403, headers: { 'Access-Control-Allow-Origin': '*' } }) }
  const listed = [...blogsOn(JSON.parse(row.roll || '[]')), ...blogsOn(JSON.parse(row.overflow || '[]'))]
    .filter(entry => entry.domain !== domain && !isDenied(entry.domain, denied))
  const names = new Map(listed.map(entry => [entry.domain, entry.title || entry.domain]))
  return { domain, names, posts: await newestOf(db, [...names.keys()]) }
}

const privately = type => ({ ...headers(type, MAX_AGE), 'X-Robots-Tag': 'noindex' })

export const readerFeed = async (db, raw, signature, { site, denied } = {}) => {
  const { refused, domain, names, posts } = await signedPosts(db, raw, signature, denied)
  if (refused) return refused
  const body = '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>' +
    `<title>${xmlAttr(domain)}'s reader</title><link>${xmlAttr(site)}</link>` +
    `<description>The newest posts from the blogs on ${xmlAttr(domain)}'s roll</description>` +
    posts.map(post => item(post, names)).join('') + '</channel></rss>'
  return new Response(body, { headers: privately('application/rss+xml; charset=utf-8') })
}

// the same, for the embed's reader on your own site
export const readerJson = async (db, raw, signature, { denied } = {}) => {
  const { refused, names, posts } = await signedPosts(db, raw, signature, denied)
  if (refused) return refused
  const body = posts.map(post => ({ domain: post.domain, name: names.get(post.domain) || post.domain, url: post.url, title: post.title, date: post.date, content: post.content }))
  return new Response(JSON.stringify(body), { headers: privately('application/json') })
}
