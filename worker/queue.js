// The cron's work queue. Two jobs per blog, each with a due time:
//   roll: read its blogroll (owners, and owners' friends)
//   feed: read its feed and check new links to any owner it's in the circle of
// A run does whatever's overdue, oldest first, until the fetch budget or the
// deadline runs out. Whatever it didn't get to is still due next run.
import { loadRoll } from './blogroll.js'
import { circleFor } from './circle.js'
import { loadFeed } from './feeds.js'
import { mentionCandidates, verifyMention, knownMentions, saveMentions, postBody } from './mentions.js'
import { isFullText } from './fulltext.js'
import { fetchText } from './fetch.js'
import { webHref } from './html.js'
import { bareHost, isoDate } from './utils.js'
import { feedStatus } from './feed-status.js'
import { isDenied } from './denied.js'

const HOUR = 3600000
export const ROLL_EVERY = 24 * HOUR
// the free plan's pace; the plan sets it (plan.js)
export const FEED_EVERY = 6 * HOUR
// a blog with no tag isn't looked at again until it registers (the check
// page, or someone asking for its mentions). the latest date js can hold
const NEVER = 8.64e15

export const register = (db, home, now = Date.now()) => db.prepare(
  `INSERT INTO blogs (domain, home, registered, roll_due, feed_due, added) VALUES (?, ?, 1, ?, 0, ?)
   ON CONFLICT(domain) DO UPDATE SET registered = 1, home = excluded.home, roll_due = excluded.roll_due`
).bind(bareHost(home), home, now, now).run()

export const toBlogs = rows => new Map(rows.map(r => [r.domain, { ...r, roll: r.roll ? JSON.parse(r.roll) : [], seen: r.seen ? JSON.parse(r.seen) : [] }]))

const loadBlogs = async db => toBlogs((await db.prepare('SELECT * FROM blogs').all()).results)

// new friends and circle members are due from when we first heard of them
const track = async (db, blogs, entries, now) => {
  const fresh = entries.filter(e => !blogs.has(e.domain))
  for (const e of fresh) blogs.set(e.domain, { domain: e.domain, home: e.home, registered: 0, roll_link: null, roll: [], roll_due: now, feed_due: now })
  if (!fresh.length) return
  await db.batch(fresh.map(e => db.prepare(
    'INSERT OR IGNORE INTO blogs (domain, home, roll_due, feed_due, added) VALUES (?, ?, ?, ?, ?)'
  ).bind(e.domain, e.home, now, now, now)))
}

// denied domains drop out right here, so they're never fetched or counted
const owners = (blogs, denied) => [...blogs.values()].filter(b => b.registered && !isDenied(b.domain, denied)).sort((a, b) => a.domain < b.domain ? -1 : 1)

const rolls = (blogs, denied) => new Map([...blogs.values()]
  .filter(b => b.roll_link && !isDenied(b.domain, denied))
  .map(b => [b.domain, b.roll.filter(e => !isDenied(e.domain, denied))]))

const oldestFirst = (a, b) => a.due - b.due || (a.domain < b.domain ? -1 : 1)

// whose rolls the cron reads: owners, and the friends on their rolls
const friendsOf = (own, denied) => new Set(own.filter(o => o.roll_link)
  .flatMap(o => o.roll.map(e => e.domain).filter(d => d !== o.domain && !isDenied(d, denied))))

// owners first: an owner's roll decides whose rolls matter at all
const nextRoll = (blogs, now, denied) => {
  const own = owners(blogs, denied)
  const oldestDue = list => list.filter(b => b && b.roll_due <= now).map(b => ({ ...b, due: b.roll_due })).sort(oldestFirst)[0]
  const owner = oldestDue(own)
  if (owner) return { owner: true, blog: owner }
  const friend = oldestDue([...friendsOf(own, denied)].map(d => blogs.get(d)))
  return friend ? { owner: false, blog: friend } : null
}

const circles = (blogs, denied) => {
  const all = rolls(blogs, denied)
  return owners(blogs, denied).map(o => ({ owner: o.domain, circle: circleFor(o.domain, all) }))
}

// every feed in any circle, once, with the owners it serves. hop is the
// closest it gets: 0 if it's anyone's own pick
const feedTargets = (blogs, denied) => {
  const feeds = new Map()
  for (const { owner, circle } of circles(blogs, denied)) {
    for (const m of circle) {
      if (!feeds.has(m.domain)) feeds.set(m.domain, { url: m.url, domain: m.domain, owners: [], hop: m.hop })
      const f = feeds.get(m.domain)
      f.owners.push(owner)
      f.hop = Math.min(f.hop, m.hop)
    }
  }
  return feeds
}

// how late the most overdue feed is. the number that says we've outgrown the plan
const lag = (blogs, now, denied) => Math.max(0, ...[...feedTargets(blogs, denied).keys()]
  .map(d => blogs.get(d)?.feed_due)
  .filter(due => due != null && due <= now)
  .map(due => now - due))

// what the cron would work on right now, counted the way it counts: owners
// and their friends for rolls, every circle for feeds. blogs that fell out of
// every circle never get read again, so they don't count. for npm run queue
export const queueState = (blogs, now, denied = new Set()) => {
  const own = owners(blogs, denied)
  const rollDomains = new Set([...own.map(o => o.domain), ...friendsOf(own, denied)])
  const tally = (domains, dueKey) => {
    const rows = [...domains].map(d => blogs.get(d)).filter(Boolean)
    const waits = rows.filter(b => b[dueKey] <= now).map(b => now - b[dueKey])
    return { total: rows.length, due: waits.length, oldest: Math.max(0, ...waits) }
  }
  const r = tally(rollDomains, 'roll_due')
  const f = tally(feedTargets(blogs, denied).keys(), 'feed_due')
  return { rollsDue: r.due, rolls: r.total, feedsDue: f.due, feeds: f.total, oldestRollMs: r.oldest, oldestFeedMs: f.oldest }
}

// counts D1 queries the way D1 does: a batch is one
const metered = (db, meter) => {
  const wrap = stmt => ({
    stmt,
    bind: (...p) => wrap(stmt.bind(...p)),
    run: () => { meter.queries++; return stmt.run() },
    all: () => { meter.queries++; return stmt.all() },
    first: () => { meter.queries++; return stmt.first() }
  })
  return {
    prepare: sql => wrap(db.prepare(sql)),
    batch: stmts => { meter.queries++; return db.batch(stmts.map(s => s.stmt)) }
  }
}

// a roll job is at most an update and a batch; a feed job a lookup per owner,
// a save and an update
const ROLL_QUERIES = 2
const feedQueries = f => f.owners.length + 3
// post pages already read, per excerpt blog. a feed holds 10 or 20 posts
const SEEN_KEEP = 200
// mentions only count going forward: a feed's newest posts are plenty. one
// carrying hundreds would otherwise never finish (more pages than SEEN_KEEP)
const POSTS_PER_FEED = 20
const newestPosts = posts => posts
  .map((p, i) => ({ p, i, date: isoDate(p.date) || '' }))
  .sort((a, b) => b.date.localeCompare(a.date) || a.i - b.i)
  .slice(0, POSTS_PER_FEED)
  .map(x => x.p)

// one roll job: read it, keep it, and for an owner start tracking its friends
const readRoll = async (job, { db, blogs, opts, stats, now, denied }) => {
  const b = job.blog
  const r = await loadRoll(b.home, opts)
  if (opts.meter.refused) return
  const blog = blogs.get(b.domain)
  if (r.error) {
    stats.errors.push({ domain: b.domain, error: `roll: ${r.error}` })
    Object.assign(blog, { home: r.home, roll_error: r.error, roll_checked: now, roll_due: now + ROLL_EVERY })
    await db.prepare('UPDATE blogs SET home = ?, roll_error = ?, roll_checked = ?, roll_due = ? WHERE domain = ?')
      .bind(r.home, r.error, now, now + ROLL_EVERY, b.domain).run()
  } else {
    // an owner with no tag is let go; asking again (form, feed, embed) re-registers.
    // no tag, no next look: a blog that adds one later comes and checks
    const registered = job.owner && !r.link ? 0 : blog.registered
    const due = r.link ? now + ROLL_EVERY : NEVER
    Object.assign(blog, { home: r.home, registered, roll_link: r.link, roll: r.roll, roll_error: null, roll_checked: now, roll_due: due })
    await db.prepare('UPDATE blogs SET home = ?, registered = ?, roll_link = ?, roll = ?, roll_error = NULL, roll_checked = ?, roll_due = ? WHERE domain = ?')
      .bind(r.home, registered, r.link, r.link ? JSON.stringify(r.roll) : null, now, due, b.domain).run()
  }
  stats.rolls++
  if (job.owner && blog.roll_link) await track(db, blogs, blog.roll.filter(e => e.domain !== b.domain && !isDenied(e.domain, denied)), now)
}

// the feed for a roll entry: straight to one found from this entry's page
// before, and if that stopped working, look for it again. null if out of budget
const fetchFeedFor = async (blog, f, opts) => {
  const remembered = blog.feed_url && blog.feed_from === f.url
  let feed = await loadFeed(remembered ? blog.feed_url : f.url, opts)
  if (opts.meter.refused) return null
  if (remembered && feed.error) {
    feed = await loadFeed(f.url, opts)
    if (opts.meter.refused) return null
  } else if (remembered && blog.feed_status === 'moved') {
    // skipping the page skips its redirect; it still moved
    feed.moved = blog.feed_code
  }
  feed.remember = !feed.error && (feed.found || remembered) ? feed.url : null
  return feed
}

// excerpts hide their links: read each new post from its own page, once.
// a link found there is already verified
const excerptMentions = async (f, feed, read, { opts, stats, knownFor }) => {
  const verified = []
  for (const p of feed.posts) {
    const url = webHref(p.url, feed.url)
    if (!url || bareHost(url) !== f.domain || read.has(url)) continue
    const page = await fetchText(url, opts)
    if (opts.meter.refused) return { verified, finished: false }
    // a server error or no answer gets another go next pass
    if (!page.ok && (!page.status || page.status >= 500)) {
      stats.errors.push({ domain: f.domain, error: `post: ${page.error}` })
      continue
    }
    read.add(url)
    const body = page.ok && postBody(page.text)
    if (!body) continue
    for (const owner of f.owners) {
      const known = await knownFor(owner)
      for (const c of mentionCandidates(f.domain, [{ ...p, url, content: body }], owner, feed.url)) {
        if (!known.has(c)) verified.push(c)
      }
    }
  }
  return { verified, finished: true }
}

// whole posts: every new link to an owner, checked on the real post
const fullTextMentions = async (f, feed, { opts, stats, knownFor }) => {
  const verified = []
  for (const owner of f.owners) {
    const known = await knownFor(owner)
    for (const c of mentionCandidates(f.domain, feed.posts, owner, feed.url)) {
      if (known.has(c)) continue
      const check = await verifyMention(c, { ...opts, feedUrl: feed.url })
      if (opts.meter.refused) return { verified, finished: false }
      if (check.error) stats.errors.push({ domain: f.domain, error: `post: ${check.error}` })
      else if (check.verified) verified.push(c)
      else stats.rejected++
    }
  }
  return { verified, finished: true }
}

// one feed job. false if the run ran out partway
const readFeed = async (f, ctx) => {
  const { db, blogs, opts, stats, now, knownFor } = ctx
  const blog = blogs.get(f.domain)
  const feed = await fetchFeedFor(blog, f, opts)
  if (!feed) return false
  feed.posts = newestPosts(feed.posts)

  const read = new Set(blog.seen || [])
  let found = { verified: [], finished: true }
  if (feed.error) stats.errors.push({ domain: f.domain, error: `feed: ${feed.error}` })
  else if (!isFullText(feed.posts)) found = await excerptMentions(f, feed, read, ctx)
  else found = await fullTextMentions(f, feed, ctx)

  // what we checked is kept even if we ran out partway through
  stats.saved += await saveMentions(db, found.verified)
  stats.verified += found.verified.length
  for (const c of found.verified) (await knownFor(c.toDomain)).add(c)
  const seen = [...read].slice(-SEEN_KEEP)
  blog.seen = seen
  if (!found.finished) {
    // the pages read so far stay read
    await db.prepare('UPDATE blogs SET seen = ? WHERE domain = ?').bind(JSON.stringify(seen), f.domain).run()
    return false
  }

  stats.feeds++
  const { status, error, code, lastPost } = feedStatus(feed, now)
  // friends of friends only ever mention: half the pace is still blog speed
  const next = now + (f.hop === 0 ? ctx.feedEvery : 2 * ctx.feedEvery)
  Object.assign(blog, { feed_status: status, feed_error: error, feed_code: code ?? 0, feed_last_post: lastPost, feed_checked: now, feed_due: next, feed_url: feed.remember, feed_from: f.url })
  // the live roll's title and newest post: a failed read keeps the last ones
  const np = feed.newestPost || {}
  await db.prepare('UPDATE blogs SET feed_status = ?, feed_error = ?, feed_code = ?, feed_last_post = ?, seen = ?, feed_checked = ?, feed_due = ?, feed_url = ?, feed_from = ?, ' +
    'feed_title = COALESCE(?, feed_title), post_title = COALESCE(?, post_title), post_url = COALESCE(?, post_url), post_date = COALESCE(?, post_date), ' +
    // the feed's picture as it is now: one it dropped goes too
    'feed_image = CASE WHEN ? THEN ? ELSE feed_image END WHERE domain = ?')
    .bind(status, error, code ?? 0, lastPost, JSON.stringify(seen), now, next, feed.remember, f.url,
      feed.title || null, np.url ? np.title : null, np.url || null, np.date || null,
      feed.error ? 0 : 1, feed.image || null, f.domain).run()
  return true
}

export const runQueue = async (realDb, { now = Date.now(), budget = 45, queries = 45, deadline = Infinity, domain, denied = new Set(), feedEvery = FEED_EVERY } = {}) => {
  const meter = { used: 0, limit: budget, queries: 0 }
  const db = metered(realDb, meter)
  const opts = { meter, domain }
  const stats = { rolls: 0, feeds: 0, verified: 0, rejected: 0, saved: 0, used: 0, queries: 0, lagMs: 0, errors: [], idle: false }
  const blogs = await loadBlogs(db)
  const out = (need = 1) => meter.refused || meter.used >= budget || queries - meter.queries < need || Date.now() > deadline
  const done = () => ({ ...stats, used: meter.used, queries: meter.queries, lagMs: lag(blogs, now, denied) })
  const known = new Map()
  const knownFor = async owner => {
    if (!known.has(owner)) known.set(owner, await knownMentions(db, owner))
    return known.get(owner)
  }
  const ctx = { db, blogs, opts, stats, now, denied, knownFor, feedEvery }

  // rolls first: they decide the circles, and so which feeds to read
  for (let job = nextRoll(blogs, now, denied); job; job = nextRoll(blogs, now, denied)) {
    if (out(ROLL_QUERIES)) return done()
    await readRoll(job, ctx)
    if (meter.refused) return done()
  }

  // every circle member's feed, once, matched against every owner it serves
  const feeds = feedTargets(blogs, denied)
  if (out()) return done()
  // hop 1 blogs get a row too, homed where the roll that listed them says
  const homes = new Map([...rolls(blogs, denied).values()].flat().map(e => [e.domain, e.home]).reverse())
  await track(db, blogs, [...feeds.values()].map(f => ({ domain: f.domain, home: homes.get(f.domain) })), now)

  // someone's own picks first: they fill live rolls. then oldest first
  const due = [...feeds.values()]
    .map(f => ({ ...f, due: blogs.get(f.domain).feed_due }))
    .filter(f => f.due <= now)
    .sort((a, b) => a.hop - b.hop || oldestFirst(a, b))

  for (const f of due) {
    if (out(feedQueries(f))) return done()
    try {
      if (!await readFeed(f, ctx)) return done()
    } catch (err) {
      // one feed that blows up (a value too big to save, a bug on some odd
      // input) is marked broken and waits its turn, so it can't stall the rest
      stats.errors.push({ domain: f.domain, error: `feed: ${err.message}` })
      await db.prepare('UPDATE blogs SET feed_status = ?, feed_error = ?, feed_checked = ?, feed_due = ? WHERE domain = ?')
        .bind('error', `failed: ${err.message}`.slice(0, 200), now, now + feedEvery, f.domain).run()
    }
  }

  stats.idle = true
  return done()
}
