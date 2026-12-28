// A blog's roll and circle, served: OPML for a feed reader, and the live roll
// as json for a /blogroll page.
import { xmlAttr, mapPool } from './utils.js'
import { blogsIn, getState, setState } from './db.js'
import { servable, circleOf, mentionsOf, headers, json, notFound } from './read.js'
import { postsTagged, hashtags } from './tags.js'
import { loadRoll, blogsOn } from './blogroll.js'
import { peekFeed } from './feeds.js'
import { readPub, pubsOn, pubEntry } from './pubs.js'
import { isDenied } from './denied.js'

// a roll looked at gets a fresh look at its blogs, at most this often
export const FRESHEN_EVERY = 15 * 60000
// and is kept at the edge and in browsers only briefly, so the fresh look shows
const ROLL_MAX_AGE = 300

// a mentions feed from this blogroll on a roll is a guest, not a blog: the
// page it opens is the mentions you can read. null for everything else
const MENTIONS_PATH = /^\/mentions\/[^/]+\.xml$/
export const mentionsPage = (url, site) => {
  try {
    const parsed = new URL(url)
    return parsed.host === new URL(site).host && MENTIONS_PATH.test(parsed.pathname) ? url.replace(/\.xml$/, '') : null
  } catch { return null }
}

// a set's members, or null for junk, the denied and blogs that aren't set up
const membersOf = async (db, raw, denied) => {
  const domain = servable(raw, denied)
  if (!domain) return null
  const { row, members } = await circleOf(db, domain, denied)
  return members ? { domain, members, roll: JSON.parse(row.roll || '[]') } : null
}

const opml = (domain, members, what) => {
  const outlines = members.map(blog =>
    `<outline type="rss" text="${xmlAttr(blog.title || blog.domain)}" xmlUrl="${xmlAttr(blog.url)}"${blog.home ? ` htmlUrl="${xmlAttr(blog.home)}"` : ''}/>`).join('')
  const body = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>${xmlAttr(domain)}'s ${what}</title></head><body>${outlines}</body></opml>`
  return new Response(body, { headers: { ...headers('text/x-opml; charset=utf-8'), 'Content-Disposition': `attachment; filename="${domain}-${what}.opml"` } })
}

const opmlOf = async (db, raw, denied, what, pick) => {
  const found = await membersOf(db, raw, denied)
  if (!found) return notFound()
  const picked = pick(found, denied)
  // a roll that listed a home page gets the feed the cron found there
  const feeds = new Map((await blogsIn(db, 'domain, feed_url, feed_from', picked.filter(blog => !blog.guest).map(blog => blog.domain))).map(row => [row.domain, row]))
  return opml(found.domain, picked.map(blog => {
    const feed = !blog.guest && feeds.get(blog.domain)
    return feed?.feed_url && feed.feed_from === blog.url ? { ...blog, url: feed.feed_url } : blog
  }), what)
}

// a guest in a reader: a tag or your mentions as our feed, a pub as its own
const guestTitle = entry => entry.title ||
  (entry.guest.kind === 'tag' ? hashtags(entry.guest.tag) : entry.guest.kind === 'mentions' ? `Mentions of ${entry.guest.of}` : entry.domain)

// everyone who can mention you: your roll, then your friends' rolls
export const circleOpml = (db, raw, { denied } = {}) => opmlOf(db, raw, denied, 'circle', found => found.members)

// your roll alone, whatever form you published it in, all of it in its own
// order: a reader that keeps opml live reads exactly what you picked. a pub
// goes in as its raw feed, and a reader flattens it: that's the reader's lesson
export const rollOpml = (db, raw, { denied } = {}) => opmlOf(db, raw, denied, 'roll', (found, denied) => {
  const mine = new Map(found.members.filter(blog => blog.hop === 0).map(blog => [blog.domain, blog]))
  return found.roll.flatMap(entry => entry.guest
    ? (entry.guest.kind === 'pub' && isDenied(entry.domain, denied) ? [] : [{ ...entry, title: guestTitle(entry) }])
    : mine.has(entry.domain) ? [mine.get(entry.domain)] : [])
})

// a blog's color from its name: one of a set that reads on light and dark
// pages. no gray: it reads as no color at all. fnv-1a, then scrambled so one
// letter's difference lands anywhere
const PALETTE = ['#d95f5f', '#e0823d', '#d4a017', '#8fae3a', '#3fa66b', '#2a9d8f', '#3a9bd9', '#5a72d6', '#7d5fd3', '#ad5cc7', '#d45c9c']
export const colorOf = domain => {
  let hash = 0x811c9dc5
  for (const char of domain) hash = Math.imul(hash ^ char.codePointAt(0), 0x01000193)
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return PALETTE[((hash ^ (hash >>> 16)) >>> 0) % PALETTE.length]
}

// each blog's own color, unless one earlier on the roll took it: then the
// next free one, round and round once all eleven are used
export const colorPicker = () => {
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
  const loaded = await loadRoll(owner.home || `https://${domain}/`, opts)
  const read = loaded.link && !loaded.error
  if (read) {
    await db.prepare('UPDATE blogs SET roll_link = ?, roll = ?, roll_checked = ? WHERE domain = ?')
      .bind(loaded.link, JSON.stringify(loaded.roll), now, domain).run()
  }
  const rolled = read ? loaded.roll : JSON.parse(owner.roll || '[]')
  // pubs first: they're read only here, and blogs get the cron too. last,
  // a full roll would spend the budget and leave them stale
  await mapPool(pubsOn(rolled, denied), 6, entry => readPub(db, entry, opts, now))
  const roll = blogsOn(rolled).filter(entry => !isDenied(entry.domain, denied))
  const known = new Map((await blogsIn(db, 'domain, feed_url, feed_from, post_date', roll.map(entry => entry.domain))).map(row => [row.domain, row]))
  const peeks = await mapPool(roll, 6, async entry => {
    const row = known.get(entry.domain)
    return { entry, row, peek: await peekFeed(row?.feed_url && row.feed_from === entry.url ? row.feed_url : entry.url, opts) }
  })
  const writes = []
  for (const { entry, row, peek } of peeks) {
    if (!row) {
      writes.push(db.prepare('INSERT OR IGNORE INTO blogs (domain, home, roll_due, feed_due, added) VALUES (?, ?, ?, ?, ?)')
        .bind(entry.domain, entry.home, now, now, now))
    }
    const post = peek.newestPost
    if (post && post.date > (row?.post_date || '')) {
      writes.push(db.prepare('UPDATE blogs SET post_title = ?, post_url = ?, post_date = ? WHERE domain = ?')
        .bind(post.title, post.url, post.date, entry.domain))
    }
  }
  if (writes.length) await db.batch(writes)
}

// your roll with each blog's newest post, freshest first. hop 0 only: who
// you read, not who can mention you. a view kicks off a fresh look, which
// the next view gets
// a guest's line, from our own tables: your newest mention, the tag's newest
// post, or a pub's top story. post.domain says whose it is
export const guestEntry = async (db, entry, { denied, now, site }) => {
  const { guest } = entry
  if (guest.kind === 'pub') return pubEntry(db, entry, site)
  const newest = guest.kind === 'mentions'
    ? (await mentionsOf(db, guest.of, denied, now) || []).map(mention => ({ title: mention.from_title, url: mention.from_post, date: mention.from_date, domain: mention.from_domain }))[0]
    : (await postsTagged(db, guest.tag, denied)).map(row => ({ title: row.title, url: row.post, date: row.date, domain: row.domain }))[0]
  const image = guest.kind === 'mentions' && newest
    ? (await db.prepare('SELECT feed_image FROM blogs WHERE domain = ?').bind(newest.domain).first())?.feed_image || null
    : null
  return {
    domain: entry.domain,
    home: entry.home,
    title: entry.title || (guest.kind === 'tag' ? hashtags(guest.tag) : `Mentions of ${guest.of}`),
    post: newest?.title && newest.url ? newest : null,
    updated: newest?.date || null,
    image,
    mentions: guest.kind === 'mentions',
    guest: guest.kind,
    ...(guest.kind === 'tag' ? { tag: guest.tag } : {})
  }
}

export const rollJson = async (db, raw, { site, denied, ctx, budget, self, now = Date.now() } = {}) => {
  const found = await membersOf(db, raw, denied)
  if (!found) return notFound()
  const roll = found.members.filter(blog => blog.hop === 0)
  const guests = found.roll.filter(entry => entry.guest && !(entry.guest.kind === 'pub' && isDenied(entry.domain, denied)))
  const known = new Map((await blogsIn(db, 'domain, feed_title, post_title, post_url, post_date, feed_last_post, feed_image', roll.map(blog => blog.domain))).map(row => [row.domain, row]))
  // colors go in roll order, so each keeps the one the check page gives it
  const colorFor = colorPicker()
  const colors = new Map(found.roll.map(entry => entry.guest ? [entry.url, colorFor(entry.url)] : [entry.domain, colorFor(entry.domain)]))
  const guestEntries = await Promise.all(guests.map(async entry => ({ ...await guestEntry(db, entry, { denied, now, site }), color: colors.get(entry.url) })))
  const entries = roll.map(blog => {
    const row = known.get(blog.domain) || {}
    const page = mentionsPage(blog.url, site)
    return {
      domain: blog.domain,
      home: page || blog.home,
      // the roll's own name for them first: it's who you say they are
      title: blog.title || row.feed_title || blog.domain,
      // an untitled post (a micro-post) gets no line of its own
      post: row.post_url && row.post_title ? { title: row.post_title, url: row.post_url, date: row.post_date } : null,
      // the newest post's date, or the one the cron had before it kept posts
      updated: row.post_date || row.feed_last_post || null,
      image: row.feed_image || null,
      color: colors.get(blog.domain) || colorFor(blog.domain),
      mentions: Boolean(page)
    }
  }).concat(guestEntries)
  // freshest first; nothing read yet goes last, in roll order
  const updated = entry => entry.updated || ''
  const res = json(entries.sort((a, b) => updated(b).localeCompare(updated(a))), ROLL_MAX_AGE)
  const work = freshen(db, found.domain, { budget, self, denied }).catch(err => console.error('blogroll freshen failed:', err))
  if (ctx?.waitUntil) ctx.waitUntil(work)
  else await work
  return res
}
