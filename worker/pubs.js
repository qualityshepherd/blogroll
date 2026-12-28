// Pubs: feeds a roll marks #pub. A publication, not a blog: it rides along on
// the roll showing its top story, it's never in anyone's circle, and it gets a
// page here listing its stories, each going straight to the article. Read only
// when someone looks at a roll; a visit to the page never fetches anything.
import { peekPub } from './feeds.js'
import { isDenied } from './denied.js'
import { headers, notFound } from './read.js'
import { bareHost, xmlAttr } from './utils.js'
import { webHref } from './html.js'
import { picture } from './tags.js'

export const pubPath = url => `/pubs/${encodeURIComponent(url)}`

// a pub's stories, read and kept. a failed read keeps the last ones
export const readPub = async (db, entry, opts, now) => {
  const peek = await peekPub(entry.url, opts)
  const stories = peek.error ? null : JSON.stringify(peek.stories)
  await db.prepare('INSERT INTO pubs (url, title, home, image, post_title, post_url, post_date, stories, error, checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(url) DO UPDATE SET error = excluded.error, checked = excluded.checked, title = COALESCE(excluded.title, title), home = COALESCE(excluded.home, home), ' +
    'image = CASE WHEN excluded.error IS NULL THEN excluded.image ELSE image END, post_title = COALESCE(excluded.post_title, post_title), ' +
    'post_url = COALESCE(excluded.post_url, post_url), post_date = COALESCE(excluded.post_date, post_date), stories = COALESCE(excluded.stories, stories)')
    .bind(entry.url, peek.title, peek.home, peek.image, peek.post?.title ?? null, peek.post?.url ?? null, peek.post?.date ?? null, stories, peek.error, now).run()
  return peek
}

export const pubsOn = (roll, denied) => roll.filter(entry => entry.guest?.kind === 'pub' && !isDenied(entry.domain, denied))

// a pub's line on a roll: its top story, as the last look found it. its name
// opens its page here
export const pubEntry = async (db, entry, site) => {
  const row = await db.prepare('SELECT * FROM pubs WHERE url = ?').bind(entry.url).first() || {}
  const post = row.post_url && row.post_title ? { title: row.post_title, url: row.post_url, date: row.post_date } : null
  return {
    domain: entry.domain,
    home: `${site}${pubPath(entry.url)}`,
    title: entry.title || row.title || entry.domain,
    post,
    updated: post?.date || null,
    image: row.image || null,
    mentions: false,
    guest: 'pub'
  }
}

// nofollow: a spot on a pub's page is worth nothing to a search engine. the
// headline is what the feed links, the pub you chose; the outlet beside it is
// the article itself, or with none, the outlet's homepage. the story's own
// picture, or its outlet's letter, as a tag page shows a blog
const story = item => {
  const url = webHref(item.url)
  if (!url) return ''
  const article = webHref(item.article)
  const outlet = article || `${new URL(url).origin}/`
  return `<li>${picture({ image: webHref(item.image), domain: bareHost(outlet) })}<div><a href="${xmlAttr(url)}" rel="nofollow ugc">${xmlAttr(item.title || url)}</a>` +
    ` · <a class="pub-outlet" href="${xmlAttr(outlet)}" rel="nofollow ugc">${xmlAttr(bareHost(outlet))}</a>` + (item.date ? ` · <time>${xmlAttr(item.date.slice(0, 10))}</time>` : '') + '</div></li>'
}

// only pubs a roll has listed: they're the only ones ever read
export const pubPage = async (db, url, { denied }) => {
  const row = await db.prepare('SELECT * FROM pubs WHERE url = ?').bind(url).first()
  if (!row || isDenied(bareHost(url), denied)) return notFound()
  const stories = JSON.parse(row.stories || '[]')
  const title = row.title || bareHost(url)
  const home = webHref(row.home)
  const body = stories.length ? `<ul class="mentions tagged">${stories.map(story).join('')}</ul>` : '<p>Nothing read yet.</p>'
  return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${xmlAttr(title)}</title>` +
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/style.css">' +
    '</head><body><main class="container"><header><h1 class="logo"><a href="/">blogroll</a></h1></header>' +
    `<h2>${home ? `<a href="${xmlAttr(home)}">${xmlAttr(title)}</a>` : xmlAttr(title)}</h2>${body}` +
    `<p class="try">In your reader: <a href="${xmlAttr(url)}">${xmlAttr(url)}</a></p>` +
    '</main></body></html>', { headers: headers('text/html; charset=utf-8', 300) })
}
