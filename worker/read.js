// The read side: an owner's mentions as rss, and as json for the embed. All of
// it goes through the owner's circle as it is right now, so dropping a friend
// hides their mentions without deleting anything.
import { circleFor } from './circle.js'
import { isDenied } from './denied.js'
import { register } from './queue.js'
import { bareHost, xmlAttr } from './utils.js'
import { webHref } from './html.js'
import { urlMatchKey } from './url-normalize.js'
import { bump, today } from './db.js'

const DAY = 86400000
// strangers asking about unknown blogs can only queue this many checks a day
export const LAZY_PER_DAY = 20
const FEED_ITEMS = 50
// a /mentions page shows the latest hundred; the feed and the embed cover the rest
const ALL_LIMIT = 100

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
const DOMAIN_RE = new RegExp(`^(?:${LABEL}\\.)+${LABEL}(?::\\d{1,5})?$`)
export const cleanDomain = raw => {
  const d = String(raw || '').toLowerCase().replace(/^www\./, '')
  return d.length <= 253 && DOMAIN_RE.test(d) ? d : null
}

export const headers = (type, maxAge = 1800) => ({
  'Content-Type': type,
  'Cache-Control': `public, max-age=${maxAge}`,
  'Access-Control-Allow-Origin': '*'
})
export const json = (body, maxAge) => new Response(JSON.stringify(body), { headers: headers('application/json', maxAge) })
// readable from other sites too: the embed needs to tell "no such blog" from
// a network failure
export const notFound = () => new Response('not found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } })

// the domain to serve, or null for junk and the denied
export const servable = (raw, denied) => {
  const domain = cleanDomain(raw)
  return domain && !isDenied(domain, denied) ? domain : null
}

// who can mention a blog right now, with where each lives and what its roll
// calls them. denied blogs drop out first. circle is null if not set up
export const circleOf = async (db, domain, denied) => {
  const row = await db.prepare('SELECT registered, roll_link, roll, roll_checked FROM blogs WHERE domain = ?').bind(domain).first()
  if (!row?.registered || !row.roll_link) return { row, circle: null }
  const allowed = roll => roll.filter(e => !isDenied(e.domain, denied))
  const roll = allowed(JSON.parse(row.roll || '[]'))
  const rolls = new Map([[domain, roll]])
  const friends = roll.map(e => e.domain)
  if (friends.length) {
    const { results } = await db.prepare(`SELECT domain, roll FROM blogs WHERE roll_link IS NOT NULL AND domain IN (${friends.map(() => '?').join(',')})`)
      .bind(...friends).all()
    for (const r of results) rolls.set(r.domain, allowed(JSON.parse(r.roll || '[]')))
  }
  const members = circleFor(domain, rolls)
  // the first roll to list a blog names it and says where it lives
  const listed = new Map([...rolls.values()].flat().map(e => [e.domain, e]).reverse())
  return {
    row,
    circle: new Map(members.map(m => [m.domain, m.via])),
    members: members.map(m => ({ ...m, home: listed.get(m.domain)?.home, title: listed.get(m.domain)?.title }))
  }
}

// someone wants mentions for a blog we're not serving: check it soon. a blog
// we checked in the last day and found no tag on waits; so does everyone
// past today's cap
const wake = async (db, domain, row, now) => {
  if (row?.registered) return
  if (row && !row.roll_link && row.roll_checked && now - row.roll_checked < DAY) return
  if (await bump(db, `lazy:${today(now)}`) > LAZY_PER_DAY) return
  await register(db, `https://${domain}/`, now)
}

// a blog's mentions from its current circle, newest first. null, and a check
// queued, for a blog that isn't set up
const mentionsOf = async (db, domain, denied, now) => {
  const { row, circle } = await circleOf(db, domain, denied)
  if (!circle) {
    await wake(db, domain, row, now)
    return null
  }
  const { results } = await db.prepare(
    'SELECT from_domain, from_post, from_title, from_date, to_url, found_at FROM mentions WHERE to_domain = ? ORDER BY COALESCE(from_date, found_at) DESC'
  ).bind(domain).all()
  return results.filter(m => circle.has(m.from_domain)).map(m => ({ ...m, via: circle.get(m.from_domain) }))
}

const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]))

const rfc822 = m => new Date(m.from_date || `${m.found_at.replace(' ', 'T')}Z`).toUTCString()

const item = m => '<item>' +
  `<title>${xmlAttr(m.from_title || m.from_post)}</title>` +
  `<link>${xmlAttr(m.from_post)}</link>` +
  `<guid isPermaLink="false">${xmlAttr(`${m.from_post} ${m.to_url}`)}</guid>` +
  `<pubDate>${rfc822(m)}</pubDate>` +
  `<description>${xmlAttr(`<p>${xmlAttr(m.from_domain)} linked to <a href="${xmlAttr(m.to_url)}">${xmlAttr(m.to_url)}</a>` +
    `${m.via.length ? `, via ${xmlAttr(m.via.join(', '))}` : ''}</p>`)}</description>` +
  '</item>'

const explainer = (domain, site) => '<item>' +
  `<title>Set up mentions for ${xmlAttr(domain)}</title>` +
  `<link>${xmlAttr(site)}</link>` +
  `<guid isPermaLink="false">setup ${xmlAttr(domain)}</guid>` +
  `<description><![CDATA[<p>No <code>&lt;link rel="blogroll"&gt;</code> on ${xmlAttr(domain)} yet. ` +
  'Add one pointing at your blogroll and this feed fills with mentions from the blogs on it. ' +
  `Just added it? It gets checked within the hour. More at <a href="${xmlAttr(site)}">${xmlAttr(site)}</a>.</p>]]></description>` +
  '</item>'

// the feed's own address and when its newest mention landed, as validators like
const rss = (domain, site, items, newest) => new Response('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>' +
  `<title>Mentions of ${xmlAttr(domain)}</title><link>${xmlAttr(site)}</link>` +
  `<description>Posts from ${xmlAttr(domain)}'s blogroll that link to it</description>` +
  `<atom:link href="${xmlAttr(`${site}/mentions/${domain}.xml`)}" rel="self" type="application/rss+xml"/>` +
  (newest ? `<lastBuildDate>${rfc822(newest)}</lastBuildDate>` : '') +
  items.join('') + '</channel></rss>', { headers: headers('application/rss+xml; charset=utf-8') })

export const mentionFeed = async (db, raw, { site, now = Date.now(), denied }) => {
  const domain = servable(raw, denied)
  if (!domain) return notFound()
  const mentions = await mentionsOf(db, domain, denied, now)
  if (!mentions) return rss(domain, site, [explainer(domain, site)])
  const shown = mentions.slice(0, FEED_ITEMS)
  return rss(domain, site, shown.map(item), shown[0])
}

// every mention of a blog, for a /mentions page
export const allMentions = async (db, raw, { now = Date.now(), denied } = {}) => {
  const domain = servable(raw, denied)
  if (!domain) return notFound()
  const mentions = await mentionsOf(db, domain, denied, now) || []
  return json(mentions.slice(0, ALL_LIMIT).map(m => pick(m, ['from_domain', 'from_post', 'from_title', 'from_date', 'to_url', 'via'])))
}

// one page's mentions, for the embed under a post
export const pageMentions = async (db, rawUrl, { now = Date.now(), denied } = {}) => {
  const url = webHref(rawUrl)
  const domain = cleanDomain(url && bareHost(url))
  if (!domain) return new Response('need a url', { status: 400 })
  if (isDenied(domain, denied)) return notFound()
  const want = urlMatchKey(url)
  const mentions = await mentionsOf(db, domain, denied, now) || []
  return json(mentions
    .filter(m => urlMatchKey(m.to_url) === want)
    .map(m => pick(m, ['from_domain', 'from_post', 'from_title', 'from_date', 'via'])))
}
