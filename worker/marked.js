// Feeds a roll marks #pub or #notes: guests, never in a circle, each with a
// page here. Read only on a roll view; a page visit never fetches. They live
// in the pubs table, named before notes.
import { peekMarked } from './feeds.js'
import { isDenied } from './denied.js'
import { htmlPage, notFound } from './read.js'
import { bareHost, xmlAttr } from './utils.js'
import { webHref } from './html.js'
import { keptPost } from './db.js'
import { picture } from './tags.js'

const PAGES = { pub: 'pubs', notes: 'notes' }
const markedPath = (url, kind = 'pub') => `/${PAGES[kind]}/${encodeURIComponent(url)}`

// a marked feed's stories, read and kept. a failed read keeps the last ones
export const readMarked = async (db, entry, opts, now) => {
  const peek = await peekMarked(entry.url, opts)
  const stories = peek.error ? null : JSON.stringify(peek.stories)
  await db.prepare('INSERT INTO pubs (url, title, home, image, post_title, post_url, post_date, stories, error, checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(url) DO UPDATE SET error = excluded.error, checked = excluded.checked, title = COALESCE(excluded.title, title), home = COALESCE(excluded.home, home), ' +
    'image = CASE WHEN excluded.error IS NULL THEN excluded.image ELSE image END, post_title = COALESCE(excluded.post_title, post_title), ' +
    'post_url = COALESCE(excluded.post_url, post_url), post_date = COALESCE(excluded.post_date, post_date), stories = COALESCE(excluded.stories, stories)')
    .bind(entry.url, peek.title, peek.home, peek.image, peek.post?.title ?? null, peek.post?.url ?? null, peek.post?.date ?? null, stories, peek.error, now).run()
  return peek
}

export const isMarked = entry => Boolean(PAGES[entry.guest?.kind])
export const deniedMarked = (entry, denied) => isMarked(entry) && isDenied(entry.domain, denied)
export const markedOn = (roll, denied) => roll.filter(entry => isMarked(entry) && !isDenied(entry.domain, denied))

// a marked feed's line on a roll: a pub's top story, as the last look found
// it, or notes' newest post. its name opens its page here
export const markedEntry = async (db, entry, site) => {
  const row = await db.prepare('SELECT * FROM pubs WHERE url = ?').bind(entry.url).first() || {}
  const post = keptPost(row)
  return {
    domain: entry.domain,
    home: `${site}${markedPath(entry.url, entry.guest.kind)}`,
    title: entry.title || row.title || entry.domain,
    post,
    updated: post?.date || null,
    image: row.image || null,
    mentions: false,
    guest: entry.guest.kind
  }
}

// nofollow: a pub page link is worth nothing to a search engine. the headline
// is the feed's link; the outlet is the article, else its homepage
const story = item => {
  const url = webHref(item.url)
  if (!url) return ''
  const article = webHref(item.article)
  const outlet = article || `${new URL(url).origin}/`
  return `<li>${picture({ image: webHref(item.image), domain: bareHost(outlet) })}<div><a href="${xmlAttr(url)}" rel="nofollow ugc">${xmlAttr(item.title || url)}</a>` +
    ` · <a class="pub-outlet" href="${xmlAttr(outlet)}" rel="nofollow ugc">${xmlAttr(bareHost(outlet))}</a>` + (item.date ? ` · <time>${xmlAttr(item.date.slice(0, 10))}</time>` : '') + '</div></li>'
}

// whose a post is, from its /@name, when it isn't the feed's own person
const handle = url => {
  try {
    const parsed = new URL(url)
    const name = parsed.pathname.match(/^\/(@[^/]+)/)?.[1]
    return name ? `${name}@${parsed.host}` : null
  } catch { return null }
}
export const authorOf = (url, home) => {
  const who = handle(url)
  return who && who !== handle(home) ? who : null
}

// a note: picture, its first line to the original, whose and when
const note = row => item => {
  const url = webHref(item.url)
  if (!url) return ''
  const who = authorOf(url, row.home)
  const pic = who ? picture({ domain: who.slice(1) }) : picture({ image: webHref(row.image), domain: bareHost(url) })
  return `<li>${pic}<div><a href="${xmlAttr(url)}" rel="nofollow ugc">${xmlAttr(item.title || bareHost(url))}</a>` +
    (who ? ` · ${xmlAttr(who)}` : '') + (item.date ? ` · <time>${xmlAttr(item.date.slice(0, 10))}</time>` : '') + '</div></li>'
}

// only feeds a roll has listed: they're the only ones ever read
const page = kind => async (db, url, { denied }) => {
  const row = await db.prepare('SELECT * FROM pubs WHERE url = ?').bind(url).first()
  if (!row || isDenied(bareHost(url), denied)) return notFound()
  const stories = JSON.parse(row.stories || '[]')
  const title = row.title || bareHost(url)
  const home = webHref(row.home)
  const body = stories.length ? `<ul class="mentions tagged">${stories.map(kind === 'notes' ? note(row) : story).join('')}</ul>` : '<p>Nothing read yet.</p>'
  // not our feed, so no alternate
  return htmlPage({ title, feed: url, alternate: false, heading: home ? `<a href="${xmlAttr(home)}">${xmlAttr(title)}</a>` : xmlAttr(title), body, maxAge: 300 })
}

export const pubPage = page('pub')
export const notesPage = page('notes')
