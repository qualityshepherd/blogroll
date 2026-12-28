// The read side: an owner's mentions as rss, and as json for the embed. All of
// it goes through the owner's circle as it is right now, so dropping a friend
// hides their mentions without deleting anything.
import { circleFor } from './circle.js'
import { blogsOn } from './blogroll.js'
import { isDenied } from './denied.js'
import { register } from './queue.js'
import { bareHost, xmlAttr, cardTags } from './utils.js'
import { webHref } from './html.js'
import { urlMatchKey } from './url-normalize.js'
import { bump, today } from './db.js'

const DAY = 86400000
// strangers asking about unknown blogs can only queue this many checks a day
export const LAZY_PER_DAY = 20
// feed, page and json all show the newest 42, same as a roll
const SHOWN = 42

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
const DOMAIN_RE = new RegExp(`^(?:${LABEL}\\.)+${LABEL}(?::\\d{1,5})?$`)
const cleanDomain = raw => {
  const domain = String(raw || '').toLowerCase().replace(/^www\./, '')
  return domain.length <= 253 && DOMAIN_RE.test(domain) ? domain : null
}

// a domain however it's typed: brine.dev, https://www.brine.dev/some/post
export const typedDomain = raw => {
  const typed = String(raw || '').trim()
  return cleanDomain(typed.includes('://') ? bareHost(typed) : typed.split('/')[0])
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
  const allowed = roll => blogsOn(roll).filter(entry => !isDenied(entry.domain, denied))
  const roll = allowed(JSON.parse(row.roll || '[]'))
  const rolls = new Map([[domain, roll]])
  const friends = roll.map(entry => entry.domain)
  if (friends.length) {
    const { results } = await db.prepare(`SELECT domain, roll FROM blogs WHERE roll_link IS NOT NULL AND domain IN (${friends.map(() => '?').join(',')})`)
      .bind(...friends).all()
    for (const friend of results) rolls.set(friend.domain, allowed(JSON.parse(friend.roll || '[]')))
  }
  const members = circleFor(domain, rolls)
  // the first roll to list a blog names it and says where it lives
  const listed = new Map([...rolls.values()].flat().map(entry => [entry.domain, entry]).reverse())
  return {
    row,
    circle: new Map(members.map(member => [member.domain, member.via])),
    members: members.map(member => ({ ...member, home: listed.get(member.domain)?.home, title: listed.get(member.domain)?.title }))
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
export const mentionsOf = async (db, domain, denied, now) => {
  const { row, circle } = await circleOf(db, domain, denied)
  if (!circle) {
    await wake(db, domain, row, now)
    return null
  }
  const { results } = await db.prepare(
    'SELECT from_domain, from_post, from_title, from_date, to_url, found_at FROM mentions WHERE to_domain = ? ORDER BY COALESCE(from_date, found_at) DESC'
  ).bind(domain).all()
  return results.filter(mention => circle.has(mention.from_domain)).map(mention => ({ ...mention, via: circle.get(mention.from_domain) }))
}

const pick = (row, keys) => Object.fromEntries(keys.map(key => [key, row[key]]))

const rfc822 = mention => new Date(mention.from_date || `${mention.found_at.replace(' ', 'T')}Z`).toUTCString()

const item = mention => '<item>' +
  `<title>${xmlAttr(mention.from_title || mention.from_post)}</title>` +
  `<link>${xmlAttr(mention.from_post)}</link>` +
  `<guid isPermaLink="false">${xmlAttr(`${mention.from_post} ${mention.to_url}`)}</guid>` +
  `<pubDate>${rfc822(mention)}</pubDate>` +
  `<description>${xmlAttr(`<p>${xmlAttr(mention.from_domain)} linked to <a href="${xmlAttr(mention.to_url)}">${xmlAttr(mention.to_url)}</a>` +
    `${mention.via.length ? `, via ${xmlAttr(mention.via.join(', '))}` : ''}</p>`)}</description>` +
  '</item>'

const explainer = (domain, site) => '<item>' +
  `<title>Set up mentions for ${xmlAttr(domain)}</title>` +
  `<link>${xmlAttr(site)}</link>` +
  `<guid isPermaLink="false">setup ${xmlAttr(domain)}</guid>` +
  `<description><![CDATA[<p>No <code>&lt;link rel="blogroll"&gt;</code> on ${xmlAttr(domain)} yet. ` +
  'Add one pointing at your blogroll and this feed fills with mentions from the blogs on it. ' +
  `Just added it? It gets checked within the hour. More at <a href="${xmlAttr(site)}">${xmlAttr(site)}</a>.</p>]]></description>` +
  '</item>'

// the feed's own address and when its newest mention landed, as validators like.
// its picture is whoever linked you last, so on a roll it's a guest appearance
const rss = (domain, site, items, newest, image) => new Response('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>' +
  `<title>Mentions of ${xmlAttr(domain)}</title><link>${xmlAttr(site)}</link>` +
  `<description>Posts from ${xmlAttr(domain)}'s circle that link to it</description>` +
  (image ? `<image><url>${xmlAttr(image)}</url><title>Mentions of ${xmlAttr(domain)}</title><link>${xmlAttr(site)}</link></image>` : '') +
  `<atom:link href="${xmlAttr(`${site}/mentions/${domain}.xml`)}" rel="self" type="application/rss+xml"/>` +
  (newest ? `<lastBuildDate>${rfc822(newest)}</lastBuildDate>` : '') +
  items.join('') + '</channel></rss>', { headers: headers('application/rss+xml; charset=utf-8') })

export const mentionFeed = async (db, raw, { site, now = Date.now(), denied }) => {
  const domain = servable(raw, denied)
  if (!domain) return notFound()
  const mentions = await mentionsOf(db, domain, denied, now)
  if (!mentions) return rss(domain, site, [explainer(domain, site)])
  const shown = mentions.slice(0, SHOWN)
  const mentioner = shown[0] && await db.prepare('SELECT feed_image FROM blogs WHERE domain = ?').bind(shown[0].from_domain).first()
  return rss(domain, site, shown.map(item), shown[0], webHref(mentioner?.feed_image))
}

// a page of ours: the logo, a heading (html), the list (html), and the feed
// it comes from, for a reader. alternate: a reader finding the page finds it
export const htmlPage = ({ title, card = '', feed, shown = feed, alternate = true, heading, body, maxAge }) => new Response('<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  `<title>${xmlAttr(title)}</title>${card}` +
  '<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/style.css">' +
  (alternate ? `<link rel="alternate" type="application/rss+xml" href="${xmlAttr(feed)}">` : '') +
  '</head><body><main class="container"><header><h1 class="logo"><a href="/">blogroll</a></h1></header>' +
  `<h2>${heading}</h2>${body}` +
  `<p class="try">In your reader: <a href="${xmlAttr(feed)}">${xmlAttr(shown)}</a></p>` +
  '</main></body></html>', { headers: headers('text/html; charset=utf-8', maxAge) })

// the feed as a page a person can read. every word escaped, only http(s) links
const page = (domain, site, body) => htmlPage({
  title: `Mentions of ${domain}`,
  card: cardTags({ title: `Mentions of ${domain}`, description: `Posts from ${domain}'s circle that link to it`, url: `${site}/mentions/${domain}`, image: `${site}/og.png`, wide: true }),
  feed: `/mentions/${domain}.xml`,
  shown: `${site}/mentions/${domain}.xml`,
  heading: xmlAttr(`Mentions of ${domain}`),
  body
})

const shortDate = mention => new Date(mention.from_date || `${mention.found_at.replace(' ', 'T')}Z`).toISOString().slice(0, 10)

const entry = mention => {
  const post = webHref(mention.from_post)
  if (!post) return ''
  const via = mention.via.length ? ` via ${mention.via.join(', ')}` : ''
  let on = ''
  try { on = ` on ${new URL(mention.to_url).pathname}` } catch {}
  return `<li><a href="${xmlAttr(post)}">${xmlAttr(mention.from_title || post)}</a>` +
    ` · ${xmlAttr(mention.from_domain + via + on)} · <time>${shortDate(mention)}</time></li>`
}

export const mentionPage = async (db, raw, { site, now = Date.now(), denied } = {}) => {
  const domain = servable(raw, denied)
  if (!domain) return notFound()
  const mentions = await mentionsOf(db, domain, denied, now)
  if (!mentions) return page(domain, site, `<p>No <code>&lt;link rel="blogroll"&gt;</code> on ${xmlAttr(domain)} yet. <a href="/?domain=${xmlAttr(domain)}">Check it</a> to see how.</p>`)
  if (!mentions.length) return page(domain, site, '<p>No mentions yet.</p>')
  return page(domain, site, `<ul class="mentions">${mentions.slice(0, SHOWN).map(entry).join('')}</ul>`)
}

// every mention of a blog, for a /mentions page
export const allMentions = async (db, raw, { now = Date.now(), denied } = {}) => {
  const domain = servable(raw, denied)
  if (!domain) return notFound()
  const mentions = await mentionsOf(db, domain, denied, now) || []
  return json(mentions.slice(0, SHOWN).map(mention => pick(mention, ['from_domain', 'from_post', 'from_title', 'from_date', 'to_url', 'via'])))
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
    .filter(mention => urlMatchKey(mention.to_url) === want)
    .map(mention => pick(mention, ['from_domain', 'from_post', 'from_title', 'from_date', 'via'])))
}
