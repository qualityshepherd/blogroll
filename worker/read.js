// The read side: an owner's mentions as rss, and one page's mentions as json
// for the embed. Both go through the owner's circle as it is right now, so
// dropping a friend hides their mentions without deleting anything.
import { circleFor } from './circle.js'
import { isDenied } from './denied.js'
import { register } from './queue.js'
import { bareHost, xmlAttr } from './utils.js'
import { webHref } from './html.js'
import { urlMatchKey } from './url-normalize.js'

const DAY = 86400000
// strangers asking about unknown blogs can only queue this many checks a day
export const LAZY_PER_DAY = 20
const FEED_ITEMS = 50

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
const DOMAIN_RE = new RegExp(`^(?:${LABEL}\\.)+${LABEL}(?::\\d{1,5})?$`)
export const cleanDomain = raw => {
  const d = String(raw || '').toLowerCase().replace(/^www\./, '')
  return d.length <= 253 && DOMAIN_RE.test(d) ? d : null
}

// domain -> who vouched ([] for your own friends), or null if not set up
// denied domains drop out of every roll first, so they show nowhere and
// bring nobody in
const circleOf = async (db, domain, denied) => {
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
  const key = `lazy:${new Date(now).toISOString().slice(0, 10)}`
  // count and read back in one step: strangers arriving together each see the others
  const count = await db.prepare("INSERT INTO state (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value")
    .bind(key).first()
  if (Number(count.value) > LAZY_PER_DAY) return
  await register(db, `https://${domain}/`, now)
}

const mentionsTo = async (db, domain, circle) => {
  const { results } = await db.prepare(
    'SELECT from_domain, from_post, from_title, from_date, to_url, found_at FROM mentions WHERE to_domain = ? ORDER BY COALESCE(from_date, found_at) DESC'
  ).bind(domain).all()
  return results.filter(m => circle.has(m.from_domain)).map(m => ({ ...m, via: circle.get(m.from_domain) }))
}

const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]))

const headers = type => ({
  'Content-Type': type,
  'Cache-Control': 'public, max-age=1800',
  'Access-Control-Allow-Origin': '*'
})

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

const rss = (domain, site, items) => '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>' +
  `<title>Mentions of ${xmlAttr(domain)}</title><link>${xmlAttr(site)}</link>` +
  `<description>Posts from ${xmlAttr(domain)}'s blogroll that link to it</description>` +
  items.join('') + '</channel></rss>'

export const mentionFeed = async (db, rawDomain, { site, now = Date.now(), denied }) => {
  const domain = cleanDomain(rawDomain)
  if (!domain || isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const { row, circle } = await circleOf(db, domain, denied)
  if (!circle) {
    await wake(db, domain, row, now)
    return new Response(rss(domain, site, [explainer(domain, site)]), { headers: headers('application/rss+xml; charset=utf-8') })
  }
  const items = (await mentionsTo(db, domain, circle)).slice(0, FEED_ITEMS).map(item)
  return new Response(rss(domain, site, items), { headers: headers('application/rss+xml; charset=utf-8') })
}

const opml = (domain, members, what) => {
  const outlines = members.map(m =>
    `<outline type="rss" text="${xmlAttr(m.title || m.domain)}" xmlUrl="${xmlAttr(m.url)}"${m.home ? ` htmlUrl="${xmlAttr(m.home)}"` : ''}/>`).join('')
  const body = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>${xmlAttr(domain)}'s ${what}</title></head><body>${outlines}</body></opml>`
  return new Response(body, { headers: { ...headers('text/x-opml; charset=utf-8'), 'Content-Disposition': `attachment; filename="${domain}-${what}.opml"` } })
}

// D1 takes at most 100 values in one query: a circle can be bigger, so
// blogs are looked up a batch at a time
const IN_BATCH = 90
const blogsIn = async (db, columns, domains) => {
  const rows = []
  for (let i = 0; i < domains.length; i += IN_BATCH) {
    const batch = domains.slice(i, i + IN_BATCH)
    const { results } = await db.prepare(`SELECT ${columns} FROM blogs WHERE domain IN (${batch.map(() => '?').join(',')})`).bind(...batch).all()
    rows.push(...results)
  }
  return rows
}

const opmlFor = async (db, rawDomain, denied, what, pick) => {
  const domain = cleanDomain(rawDomain)
  if (!domain || isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const { members } = await circleOf(db, domain, denied)
  if (!members) return new Response('not found', { status: 404 })
  const picked = pick(members)
  // a roll that listed a home page gets the feed the cron found there
  const found = new Map()
  for (const r of await blogsIn(db, 'domain, feed_url, feed_from', picked.map(m => m.domain))) {
    if (r.feed_url) found.set(r.domain, r)
  }
  return opml(domain, picked.map(m => {
    const f = found.get(m.domain)
    return f && f.feed_from === m.url ? { ...m, url: f.feed_url } : m
  }), what)
}

// your whole circle, your roll then your friends' rolls, as opml for a feed
// reader: subscribe to everyone who can mention you
export const circleOpml = (db, rawDomain, { denied } = {}) => opmlFor(db, rawDomain, denied, 'circle', m => m)

// your roll alone, as opml whatever form you published it in: a reader that
// keeps opml live reads exactly who you picked
export const rollOpml = (db, rawDomain, { denied } = {}) => opmlFor(db, rawDomain, denied, 'roll', m => m.filter(e => e.hop === 0))

// a blog's own color, from its name: one of a set that reads on light and
// dark pages, the same every time
export const PALETTE = ['#d95f5f', '#e0823d', '#d4a017', '#8fae3a', '#3fa66b', '#2a9d8f', '#3a9bd9', '#5a72d6', '#7d5fd3', '#ad5cc7', '#d45c9c', '#8a8f98']

// fnv-1a, then scrambled so one letter's difference lands anywhere
export const colorOf = domain => {
  let h = 0x811c9dc5
  for (const c of domain) h = Math.imul(h ^ c.codePointAt(0), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return PALETTE[((h ^ (h >>> 16)) >>> 0) % PALETTE.length]
}

// your roll with each blog's newest post, freshest first, for a /blogroll
// page. hop 0 only: who you read, not who can mention you
export const rollJson = async (db, rawDomain, { denied } = {}) => {
  const domain = cleanDomain(rawDomain)
  if (!domain || isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const { members } = await circleOf(db, domain, denied)
  if (!members) return new Response('not found', { status: 404 })
  const roll = members.filter(m => m.hop === 0)
  const known = new Map()
  for (const r of await blogsIn(db, 'domain, feed_title, post_title, post_url, post_date, feed_last_post, feed_image', roll.map(m => m.domain))) known.set(r.domain, r)
  // each blog's own color, unless one earlier on the roll has it: then the
  // next free one. round and round once all twelve are used
  const used = new Map()
  let given = 0
  const colorFor = domain => {
    const round = Math.floor(given++ / PALETTE.length)
    let i = PALETTE.indexOf(colorOf(domain))
    while ((used.get(PALETTE[i]) || 0) > round) i = (i + 1) % PALETTE.length
    used.set(PALETTE[i], (used.get(PALETTE[i]) || 0) + 1)
    return PALETTE[i]
  }
  const entries = roll.map(m => {
    const b = known.get(m.domain) || {}
    return {
      domain: m.domain,
      home: m.home,
      // the roll's own name for them first: it's who you say they are
      title: m.title || b.feed_title || m.domain,
      post: b.post_url ? { title: b.post_title || '', url: b.post_url, date: b.post_date } : null,
      // the newest post's date, or the one the cron had before it kept posts
      updated: b.post_date || b.feed_last_post || null,
      image: b.feed_image || null,
      color: colorFor(m.domain)
    }
  })
  // freshest first; nothing read yet goes last, in roll order
  const at = e => e.updated || ''
  entries.sort((a, b) => at(b).localeCompare(at(a)))
  return new Response(JSON.stringify(entries), { headers: headers('application/json') })
}

// every mention of a blog, newest first, for a /mentions page. the latest
// hundred; the feed and the per-post embed cover the rest
const ALL_LIMIT = 100
export const allMentions = async (db, rawDomain, { now = Date.now(), denied } = {}) => {
  const domain = cleanDomain(rawDomain)
  if (!domain || isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const json = body => new Response(JSON.stringify(body), { headers: headers('application/json') })
  const { row, circle } = await circleOf(db, domain, denied)
  if (!circle) {
    await wake(db, domain, row, now)
    return json([])
  }
  return json((await mentionsTo(db, domain, circle)).slice(0, ALL_LIMIT)
    .map(m => pick(m, ['from_domain', 'from_post', 'from_title', 'from_date', 'to_url', 'via'])))
}

export const pageMentions = async (db, rawUrl, { now = Date.now(), denied } = {}) => {
  const url = webHref(rawUrl)
  const domain = cleanDomain(url && bareHost(url))
  if (!domain) return new Response('need a url', { status: 400 })
  if (isDenied(domain, denied)) return new Response('not found', { status: 404 })
  const json = body => new Response(JSON.stringify(body), { headers: headers('application/json') })
  const { row, circle } = await circleOf(db, domain, denied)
  if (!circle) {
    await wake(db, domain, row, now)
    return json([])
  }
  const want = urlMatchKey(url)
  return json((await mentionsTo(db, domain, circle))
    .filter(m => urlMatchKey(m.to_url) === want)
    .map(m => pick(m, ['from_domain', 'from_post', 'from_title', 'from_date', 'via'])))
}
