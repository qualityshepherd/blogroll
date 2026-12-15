// A blog's roll and circle, served: OPML for a feed reader, and the live roll
// as json for a /blogroll page.
import { xmlAttr, mapPool } from './utils.js'
import { blogsIn, getState, setState } from './db.js'
import { servable, circleOf, headers, json, notFound } from './read.js'
import { loadRoll } from './blogroll.js'
import { peekFeed } from './feeds.js'
import { isDenied } from './denied.js'

// a roll looked at gets a fresh look at its blogs, at most this often
export const FRESHEN_EVERY = 15 * 60000
// and is kept at the edge and in browsers only briefly, so the fresh look shows
const ROLL_MAX_AGE = 300

// a set's members, or null for junk, the denied and blogs that aren't set up
const membersOf = async (db, raw, denied) => {
  const domain = servable(raw, denied)
  if (!domain) return null
  const { members } = await circleOf(db, domain, denied)
  return members ? { domain, members } : null
}

const opml = (domain, members, what) => {
  const outlines = members.map(m =>
    `<outline type="rss" text="${xmlAttr(m.title || m.domain)}" xmlUrl="${xmlAttr(m.url)}"${m.home ? ` htmlUrl="${xmlAttr(m.home)}"` : ''}/>`).join('')
  const body = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>${xmlAttr(domain)}'s ${what}</title></head><body>${outlines}</body></opml>`
  return new Response(body, { headers: { ...headers('text/x-opml; charset=utf-8'), 'Content-Disposition': `attachment; filename="${domain}-${what}.opml"` } })
}

const opmlOf = async (db, raw, denied, what, pick) => {
  const found = await membersOf(db, raw, denied)
  if (!found) return notFound()
  const picked = pick(found.members)
  // a roll that listed a home page gets the feed the cron found there
  const feeds = new Map((await blogsIn(db, 'domain, feed_url, feed_from', picked.map(m => m.domain))).map(r => [r.domain, r]))
  return opml(found.domain, picked.map(m => {
    const f = feeds.get(m.domain)
    return f?.feed_url && f.feed_from === m.url ? { ...m, url: f.feed_url } : m
  }), what)
}

// everyone who can mention you: your roll, then your friends' rolls
export const circleOpml = (db, raw, { denied } = {}) => opmlOf(db, raw, denied, 'circle', m => m)

// your roll alone, whatever form you published it in: a reader that keeps
// opml live reads exactly who you picked
export const rollOpml = (db, raw, { denied } = {}) => opmlOf(db, raw, denied, 'roll', m => m.filter(e => e.hop === 0))

// a blog's color from its name: one of a set that reads on light and dark
// pages. fnv-1a, then scrambled so one letter's difference lands anywhere
const PALETTE = ['#d95f5f', '#e0823d', '#d4a017', '#8fae3a', '#3fa66b', '#2a9d8f', '#3a9bd9', '#5a72d6', '#7d5fd3', '#ad5cc7', '#d45c9c', '#8a8f98']
const colorOf = domain => {
  let h = 0x811c9dc5
  for (const c of domain) h = Math.imul(h ^ c.codePointAt(0), 0x01000193)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return PALETTE[((h ^ (h >>> 16)) >>> 0) % PALETTE.length]
}

// each blog's own color, unless one earlier on the roll took it: then the
// next free one, round and round once all twelve are used
const colorPicker = () => {
  const used = new Map()
  let given = 0
  return domain => {
    const round = Math.floor(given++ / PALETTE.length)
    let i = PALETTE.indexOf(colorOf(domain))
    while ((used.get(PALETTE[i]) || 0) > round) i = (i + 1) % PALETTE.length
    used.set(PALETTE[i], (used.get(PALETTE[i]) || 0) + 1)
    return PALETTE[i]
  }
}

// someone's looking: read the roll again, and each blog's newest post. only
// moves a post forward; a blog that fails keeps what the cron had. a blog new
// to the roll gets a row, so the cron picks it up too
const freshen = async (db, domain, { now = Date.now(), budget = 45, self, denied } = {}) => {
  const key = `fresh:${domain}`
  if (now - Number(await getState(db, key) || 0) < FRESHEN_EVERY) return
  await setState(db, key, now)
  const opts = { meter: { used: 0, limit: budget }, domain: self }
  const owner = await db.prepare('SELECT home, roll FROM blogs WHERE domain = ?').bind(domain).first()
  const r = await loadRoll(owner.home || `https://${domain}/`, opts)
  const read = r.link && !r.error
  if (read) {
    await db.prepare('UPDATE blogs SET roll_link = ?, roll = ?, roll_checked = ? WHERE domain = ?')
      .bind(r.link, JSON.stringify(r.roll), now, domain).run()
  }
  const roll = (read ? r.roll : JSON.parse(owner.roll || '[]')).filter(e => !isDenied(e.domain, denied))
  const known = new Map((await blogsIn(db, 'domain, feed_url, feed_from, post_date', roll.map(e => e.domain))).map(b => [b.domain, b]))
  const peeks = await mapPool(roll, 6, async e => {
    const b = known.get(e.domain)
    return { e, b, peek: await peekFeed(b?.feed_url && b.feed_from === e.url ? b.feed_url : e.url, opts) }
  })
  const writes = []
  for (const { e, b, peek } of peeks) {
    if (!b) {
      writes.push(db.prepare('INSERT OR IGNORE INTO blogs (domain, home, roll_due, feed_due, added) VALUES (?, ?, ?, ?, ?)')
        .bind(e.domain, e.home, now, now, now))
    }
    const p = peek.newestPost
    if (p && p.date > (b?.post_date || '')) {
      writes.push(db.prepare('UPDATE blogs SET post_title = ?, post_url = ?, post_date = ? WHERE domain = ?')
        .bind(p.title, p.url, p.date, e.domain))
    }
  }
  if (writes.length) await db.batch(writes)
}

// your roll with each blog's newest post, freshest first. hop 0 only: who
// you read, not who can mention you. a view kicks off a fresh look, which
// the next view gets
export const rollJson = async (db, raw, { denied, ctx, budget, self } = {}) => {
  const found = await membersOf(db, raw, denied)
  if (!found) return notFound()
  const roll = found.members.filter(m => m.hop === 0)
  const known = new Map((await blogsIn(db, 'domain, feed_title, post_title, post_url, post_date, feed_last_post, feed_image', roll.map(m => m.domain))).map(r => [r.domain, r]))
  const colorFor = colorPicker()
  const entries = roll.map(m => {
    const b = known.get(m.domain) || {}
    return {
      domain: m.domain,
      home: m.home,
      // the roll's own name for them first: it's who you say they are
      title: m.title || b.feed_title || m.domain,
      // an untitled post (a micro-post) gets no line of its own
      post: b.post_url && b.post_title ? { title: b.post_title, url: b.post_url, date: b.post_date } : null,
      // the newest post's date, or the one the cron had before it kept posts
      updated: b.post_date || b.feed_last_post || null,
      image: b.feed_image || null,
      color: colorFor(m.domain)
    }
  })
  // freshest first; nothing read yet goes last, in roll order
  const at = e => e.updated || ''
  const res = json(entries.sort((a, b) => at(b).localeCompare(at(a))), ROLL_MAX_AGE)
  const work = freshen(db, found.domain, { budget, self, denied }).catch(err => console.error('blogroll freshen failed:', err))
  if (ctx?.waitUntil) ctx.waitUntil(work)
  else await work
  return res
}
