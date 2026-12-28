// Tag feeds: the newest 42 posts tagged #whatever, from any blog connected to
// the rolls that started blogroll. A ring of new rolls listing only each other
// connects to nothing and reaches nobody; one real roll listing one of them
// brings them in, and dropping it (or denying it) lets them go.
import { tagList } from './feedParser.js'
import { isDenied } from './denied.js'
import { blogsOn } from './blogroll.js'
import { headers, notFound } from './read.js'
import { bareHost, isoDate, xmlAttr, cardTags } from './utils.js'
import { webHref } from './html.js'
import { blogsIn } from './db.js'
import { colorOf } from './roll.js'

const SHOWN = 42
// rolls first seen before this started the graph. all of them were real
export const SEEDS_BEFORE = Date.parse('2026-12-24T00:00:00Z')
// read this many of a tag's newest, then drop the unconnected and denied
const READ_LIMIT = 500

// a feed's own posts, each with the tags it carries now (none is an answer
// too). only posts on the blog's own site: a feed can't tag someone else's post
export const tagRows = (domain, posts, feedUrl, now) => posts.flatMap(post => {
  const url = webHref(post.url, feedUrl)
  if (!url || bareHost(url) !== domain) return []
  return [{ domain, post: url, title: post.title || null, date: isoDate(post.date) || new Date(now).toISOString(), tags: post.tags || [] }]
})

// each post's tags as it carries them now. a tag it dropped (an edit, or past
// the sixth) goes; a row already kept is only written again if its place
// moved: every feed read touching every row would eat the free plan's writes
export const saveTags = (db, posts) => {
  const statements = posts.flatMap(post => [
    db.prepare(`DELETE FROM tags WHERE post = ?${post.tags.length ? ` AND tag NOT IN (${post.tags.map(() => '?').join(',')})` : ''}`).bind(post.post, ...post.tags),
    ...post.tags.map((tag, pos) => db.prepare('INSERT INTO tags (tag, domain, post, title, date, pos) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT (tag, post) DO UPDATE SET pos = excluded.pos WHERE tags.pos != excluded.pos')
      .bind(tag, post.domain, post.post, post.title, post.date, pos))
  ])
  return statements.length ? db.batch(statements) : null
}

// every blog reachable from the starting rolls through rolls, any number of hops
export const ROLLS = 'SELECT domain, roll, added FROM blogs WHERE roll_link IS NOT NULL'
export const connected = async (db, denied) => {
  const { results } = await db.prepare(ROLLS).all()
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

// #rss #indieweb, for a list's titles
export const hashtags = tag => tag.split(',').map(one => `#${one}`).join(' ')

// what to serve: the tags, or a redirect to their one address, or a 404
const resolve = (raw, suffix) => {
  const tag = tagList(raw)
  if (!tag) return { res: notFound() }
  if (tag !== raw) return { res: new Response(null, { status: 301, headers: { Location: `/tags/${tag}${suffix}`, 'Access-Control-Allow-Origin': '*' } }) }
  return { tag }
}

// a post tagged two of them is one row
export const postsTagged = async (db, tag, denied) => {
  const tags = tag.split(',')
  const [{ results }, reached] = await Promise.all([
    db.prepare(`SELECT domain, post, title, MAX(date) AS date FROM tags WHERE tag IN (${tags.map(() => '?').join(',')}) GROUP BY post ORDER BY date DESC LIMIT ?`)
      .bind(...tags, READ_LIMIT).all(),
    connected(db, denied)
  ])
  return results.filter(row => reached.has(row.domain)).slice(0, SHOWN)
}

// each blog's own picture, from its feed, for the page's rows
const withPictures = async (db, posts) => {
  const pictures = new Map((await blogsIn(db, 'domain, feed_image', [...new Set(posts.map(row => row.domain))])).map(row => [row.domain, row.feed_image]))
  return posts.map(row => ({ ...row, image: webHref(pictures.get(row.domain)) }))
}

// the blog's picture, no referrer, or its first letter in its color: the roll's look
export const picture = row => {
  if (row.image) return `<img class="post-pic" src="${xmlAttr(row.image)}" alt="" width="48" height="48" loading="lazy" referrerpolicy="no-referrer">`
  const color = colorOf(row.domain)
  const letter = (row.domain.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase()
  return `<svg class="post-pic" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="24" fill="${color}" fill-opacity="0.2"/>` +
    `<text x="24" y="24" text-anchor="middle" dominant-baseline="central" font-size="22" fill="${color}">${xmlAttr(letter)}</text></svg>`
}

// the shown posts, each with every tag it carries, for wandering off to them
// only tags another blog shares: one only this blog uses leads nowhere but
// back to it. the tags being looked at always show, so you see why it's here
const withTheirTags = async (db, posts, tag) => {
  if (!posts.length) return posts
  const looking = tag.split(',')
  const { results } = await db.prepare(`SELECT post, tag FROM tags t WHERE post IN (${posts.map(() => '?').join(',')}) ` +
    `AND (tag IN (${looking.map(() => '?').join(',')}) OR (SELECT count(DISTINCT domain) FROM tags shared WHERE shared.tag = t.tag) > 1) ORDER BY pos, tag`)
    .bind(...posts.map(row => row.post), ...looking).all()
  const tagsOf = new Map()
  for (const row of results) tagsOf.set(row.post, [...(tagsOf.get(row.post) || []), row.tag])
  return posts.map(row => ({ ...row, tags: tagsOf.get(row.post) || [] }))
}

const rfc822 = row => new Date(row.date).toUTCString()

// in a reader: whose it is in the list (dc:creator), and a reason to open the
// item, its tags to wander off to. never the post's words: those are theirs
const item = site => row => '<item>' +
  `<title>${xmlAttr(row.title || row.post)}</title>` +
  `<link>${xmlAttr(row.post)}</link>` +
  `<guid isPermaLink="true">${xmlAttr(row.post)}</guid>` +
  `<pubDate>${rfc822(row)}</pubDate>` +
  `<dc:creator>${xmlAttr(row.domain)}</dc:creator>` +
  `<description>${xmlAttr(`<p>Read it on <a href="${xmlAttr(row.post)}">${xmlAttr(row.domain)}</a></p>` +
    (row.tags.length ? `<p>${row.tags.map(tag => `<a href="${xmlAttr(`${site}/tags/${tag}`)}">#${xmlAttr(tag)}</a>`).join(' ')}</p>` : ''))}</description>` +
  row.tags.map(tag => `<category>${xmlAttr(tag)}</category>`).join('') +
  '</item>'

export const tagFeed = async (db, raw, { site, denied }) => {
  const { tag, res } = resolve(raw, '.xml')
  if (res) return res
  const posts = await withTheirTags(db, await postsTagged(db, tag, denied), tag)
  return new Response('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>' +
    `<title>${xmlAttr(hashtags(tag))}</title><link>${xmlAttr(`${site}/tags/${tag}`)}</link>` +
    `<description>The newest posts tagged ${xmlAttr(hashtags(tag))}, from blogs on blogrolls</description>` +
    // the roll's # mark, so it looks like what it is in a reader's sidebar
    `<image><url>${xmlAttr(`${site}/tag.png`)}</url><title>${xmlAttr(hashtags(tag))}</title><link>${xmlAttr(`${site}/tags/${tag}`)}</link></image>` +
    `<atom:link href="${xmlAttr(`${site}/tags/${tag}.xml`)}" rel="self" type="application/rss+xml"/>` +
    (posts[0] ? `<lastBuildDate>${rfc822(posts[0])}</lastBuildDate>` : '') +
    posts.map(item(site)).join('') + '</channel></rss>', { headers: headers('application/rss+xml; charset=utf-8') })
}

// a tag, linked to its own page: clicking through tags is the wandering
const tagLinks = tags => tags.map(tag => `<a href="/tags/${xmlAttr(tag)}">#${xmlAttr(tag)}</a>`).join(' ')

// nofollow: a spot in a tag feed is worth nothing to a search engine
const entry = row => {
  const post = webHref(row.post)
  if (!post) return ''
  return `<li>${picture(row)}<div><a href="${xmlAttr(post)}" rel="nofollow ugc">${xmlAttr(row.title || post)}</a>` +
    ` · ${xmlAttr(row.domain)} · <time>${xmlAttr(row.date.slice(0, 10))}</time>` +
    (row.tags.length ? `<span class="post-tags">${tagLinks(row.tags)}</span>` : '') + '</div></li>'
}

export const tagPage = async (db, raw, { site, denied }) => {
  const { tag, res } = resolve(raw, '')
  if (res) return res
  const posts = await withPictures(db, await withTheirTags(db, await postsTagged(db, tag, denied), tag))
  const body = posts.length ? `<ul class="mentions tagged">${posts.map(entry).join('')}</ul>` : '<p>Nothing tagged this yet.</p>'
  return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${xmlAttr(hashtags(tag))}</title>` +
    cardTags({ title: hashtags(tag), description: `The newest posts tagged ${hashtags(tag)}, from blogs on blogrolls`, url: `${site}/tags/${tag}`, image: `${site}/tag-card.png` }) +
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/style.css">' +
    `<link rel="alternate" type="application/rss+xml" href="/tags/${xmlAttr(tag)}.xml">` +
    '</head><body><main class="container"><header><h1 class="logo"><a href="/">blogroll</a></h1></header>' +
    `<h2>${tagLinks(tag.split(','))}</h2>${body}` +
    `<p class="try">In your reader: <a href="/tags/${xmlAttr(tag)}.xml">${xmlAttr(`${site}/tags/${tag}.xml`)}</a></p>` +
    '</main></body></html>', { headers: headers('text/html; charset=utf-8') })
}
