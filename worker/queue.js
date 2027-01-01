// The cron's work queue. Two jobs per blog, each with a due time:
//   roll: read its blogroll (owners, and owners' friends)
//   feed: read its feed and check new links to any owner it's in the circle of
// A run does whatever's overdue, oldest first, until the fetch budget or the
// deadline runs out. Whatever it didn't get to is still due next run.
import { loadRoll, blogsOn } from './blogroll.js'
import { circleFor } from './circle.js'
import { loadFeed, rememberedFeed, POSTS_KEPT } from './feeds.js'
import { mentionCandidates, verifyMention, knownMentions, saveMentions } from './mentions.js'
import { bareHost, isoDate } from './utils.js'
import { feedStatus } from './feed-status.js'
import { isDenied } from './denied.js'
import { tagRows, saveTags } from './tags.js'
import { PLANS } from './plan.js'

const HOUR = 3600000
const DAY = 24 * HOUR
export const ROLL_EVERY = 24 * HOUR
// the free plan's pace; the plan sets it (plan.js)
export const FEED_EVERY = 6 * HOUR
// a blog with no tag isn't looked at again until it registers (the check
// page, or someone asking for its mentions). the latest date js can hold
const NEVER = 8.64e15

// a feed is read as often as it posts. a week quiet: every 6 hours, a month:
// daily, a year: weekly. busy ones keep the plan's pace, friends of friends
// half that. a feed with no dates doesn't say, so it isn't slowed
const QUIET = [[365 * DAY, 7 * DAY], [30 * DAY, DAY], [7 * DAY, 6 * HOUR]]
export const feedPace = ({ hop, lastPost, feedEvery, now }) => {
  const plan = hop === 0 ? feedEvery : 2 * feedEvery
  const silent = lastPost ? now - Date.parse(lastPost) : 0
  const quiet = QUIET.find(([after]) => silent >= after)?.[1] || 0
  return Math.max(plan, quiet)
}

export const register = (db, home, now = Date.now()) => db.prepare(
  `INSERT INTO blogs (domain, home, registered, roll_due, feed_due, added) VALUES (?, ?, 1, ?, ?, ?)
   ON CONFLICT(domain) DO UPDATE SET registered = 1, home = excluded.home, roll_due = excluded.roll_due`
).bind(bareHost(home), home, now, now, now).run()

export const toBlogs = rows => new Map(rows.map(row => [row.domain, { ...row, roll: row.roll ? JSON.parse(row.roll) : [] }]))

const loadBlogs = async db => toBlogs((await db.prepare('SELECT * FROM blogs').all()).results)

// new friends and circle members are due from when we first heard of them
const track = async (db, blogs, entries, now) => {
  const fresh = entries.filter(entry => !blogs.has(entry.domain))
  for (const entry of fresh) blogs.set(entry.domain, { domain: entry.domain, home: entry.home, registered: 0, roll_link: null, roll: [], roll_due: now, feed_due: now })
  if (!fresh.length) return
  await db.batch(fresh.map(entry => db.prepare(
    'INSERT OR IGNORE INTO blogs (domain, home, roll_due, feed_due, added) VALUES (?, ?, ?, ?, ?)'
  ).bind(entry.domain, entry.home, now, now, now)))
}

// denied domains drop out right here, so they're never fetched or counted
const owners = (blogs, denied) => [...blogs.values()].filter(blog => blog.registered && !isDenied(blog.domain, denied)).sort((a, b) => a.domain < b.domain ? -1 : 1)

const rolls = (blogs, denied) => new Map([...blogs.values()]
  .filter(blog => blog.roll_link && !isDenied(blog.domain, denied))
  .map(blog => [blog.domain, blogsOn(blog.roll).filter(entry => !isDenied(entry.domain, denied))]))

const oldestFirst = (a, b) => a.due - b.due || (a.domain < b.domain ? -1 : 1)

// whose rolls the cron reads: owners, and the friends on their rolls
const friendsOf = (own, denied) => new Set(own.filter(owner => owner.roll_link)
  .flatMap(owner => blogsOn(owner.roll).map(entry => entry.domain).filter(friend => friend !== owner.domain && !isDenied(friend, denied))))

// owners first: an owner's roll decides whose rolls matter at all
const nextRoll = (blogs, now, denied) => {
  const own = owners(blogs, denied)
  const oldestDue = list => list.filter(blog => blog && blog.roll_due <= now).map(blog => ({ ...blog, due: blog.roll_due })).sort(oldestFirst)[0]
  const owner = oldestDue(own)
  if (owner) return { owner: true, blog: owner }
  const friend = oldestDue([...friendsOf(own, denied)].map(domain => blogs.get(domain)))
  return friend ? { owner: false, blog: friend } : null
}

const circles = (blogs, denied) => {
  const all = rolls(blogs, denied)
  return owners(blogs, denied).map(owner => ({ owner: owner.domain, circle: circleFor(owner.domain, all) }))
}

// every feed in any circle, once, with the owners it serves. hop is the
// closest it gets: 0 if it's anyone's own pick
const feedTargets = (blogs, denied) => {
  const feeds = new Map()
  for (const { owner, circle } of circles(blogs, denied)) {
    for (const member of circle) {
      if (!feeds.has(member.domain)) feeds.set(member.domain, { url: member.url, domain: member.domain, owners: [], hop: member.hop })
      const feed = feeds.get(member.domain)
      feed.owners.push(owner)
      feed.hop = Math.min(feed.hop, member.hop)
    }
  }
  return feeds
}

// how late the most overdue feed is. the number that says we've outgrown the plan
const lag = (blogs, now, denied) => Math.max(0, ...[...feedTargets(blogs, denied).keys()]
  .map(domain => blogs.get(domain)?.feed_due)
  .filter(due => due != null && due <= now)
  .map(due => now - due))

// what the cron would work on right now, counted the way it counts: owners
// and their friends for rolls, every circle for feeds. blogs that fell out of
// every circle never get read again, so they don't count. for npm run queue
export const queueState = (blogs, now, denied = new Set()) => {
  const own = owners(blogs, denied)
  const rollDomains = new Set([...own.map(owner => owner.domain), ...friendsOf(own, denied)])
  const tally = (domains, dueKey) => {
    const rows = [...domains].map(domain => blogs.get(domain)).filter(Boolean)
    const waits = rows.filter(blog => blog[dueKey] <= now).map(blog => now - blog[dueKey])
    return { total: rows.length, due: waits.length, oldest: Math.max(0, ...waits) }
  }
  const feeds = feedTargets(blogs, denied)
  const rollTally = tally(rollDomains, 'roll_due')
  const feedTally = tally(feeds.keys(), 'feed_due')
  // a day at free's pace: own picks every feedEvery, friends of friends half as
  // often, every roll once a rollEvery. paid runs faster, so its usage can't say
  const { feedEvery, rollEvery } = PLANS.free
  const freePerDay = Math.round([...feeds.values()].reduce((sum, feed) =>
    sum + DAY / feedPace({ hop: feed.hop, lastPost: blogs.get(feed.domain)?.feed_last_post, feedEvery, now }), 0) +
    rollTally.total * DAY / rollEvery)
  return { rollsDue: rollTally.due, rolls: rollTally.total, feedsDue: feedTally.due, feeds: feedTally.total, oldestRollMs: rollTally.oldest, oldestFeedMs: feedTally.oldest, freePerDay }
}

// counts D1 queries the way D1 does: a batch is one
const metered = (db, meter) => {
  const wrap = stmt => ({
    stmt,
    bind: (...values) => wrap(stmt.bind(...values)),
    run: () => { meter.queries++; return stmt.run() },
    all: () => { meter.queries++; return stmt.all() },
    first: () => { meter.queries++; return stmt.first() }
  })
  return {
    prepare: sql => wrap(db.prepare(sql)),
    batch: stmts => { meter.queries++; return db.batch(stmts.map(wrapped => wrapped.stmt)) }
  }
}

// a roll job is at most an update and a batch; a feed job a lookup per owner,
// a save, its tags and an update
const ROLL_QUERIES = 2
const feedQueries = feed => feed.owners.length + 4
// mentions and tags only count going forward: a feed's newest 42 are plenty
const newestPosts = posts => posts
  .map((post, i) => ({ post, i, date: isoDate(post.date) || '' }))
  .sort((a, b) => b.date.localeCompare(a.date) || a.i - b.i)
  .slice(0, POSTS_KEPT)
  .map(dated => dated.post)

// one roll job: read it, keep it, and for an owner start tracking its friends
const readRoll = async (job, { db, blogs, opts, stats, now, denied, rollEvery }) => {
  const { domain, home } = job.blog
  const loaded = await loadRoll(home, opts)
  if (opts.meter.refused) return
  const blog = blogs.get(domain)
  if (loaded.error) {
    stats.errors.push({ domain, error: `roll: ${loaded.error}` })
    Object.assign(blog, { home: loaded.home, roll_error: loaded.error, roll_checked: now, roll_due: now + rollEvery })
    await db.prepare('UPDATE blogs SET home = ?, roll_error = ?, roll_checked = ?, roll_due = ? WHERE domain = ?')
      .bind(loaded.home, loaded.error, now, now + rollEvery, domain).run()
  } else {
    // an owner with no tag is let go; asking again (form, feed, embed) re-registers.
    // no tag, no next look: a blog that adds one later comes and checks
    const registered = job.owner && !loaded.link ? 0 : blog.registered
    const due = loaded.link ? now + rollEvery : NEVER
    Object.assign(blog, { home: loaded.home, registered, roll_link: loaded.link, roll: loaded.roll, roll_error: null, roll_checked: now, roll_due: due })
    await db.prepare('UPDATE blogs SET home = ?, registered = ?, roll_link = ?, roll = ?, roll_error = NULL, roll_checked = ?, roll_due = ? WHERE domain = ?')
      .bind(loaded.home, registered, loaded.link, loaded.link ? JSON.stringify(loaded.roll) : null, now, due, domain).run()
  }
  stats.rolls++
  if (job.owner && blog.roll_link) await track(db, blogs, blogsOn(blog.roll).filter(entry => entry.domain !== domain && !isDenied(entry.domain, denied)), now)
}

// the feed for a roll entry: straight to one found from this entry's page
// before, and if that stopped working, look for it again. null if out of budget
const fetchFeedFor = async (blog, target, opts) => {
  const remembered = rememberedFeed(blog, target.url)
  let feed = await loadFeed(remembered || target.url, opts)
  if (opts.meter.refused) return null
  if (remembered && feed.error) {
    feed = await loadFeed(target.url, opts)
    if (opts.meter.refused) return null
  } else if (remembered && blog.feed_status === 'moved') {
    // skipping the page skips its redirect; it still moved
    feed.moved = blog.feed_code
  }
  feed.remember = !feed.error && (feed.found || remembered) ? feed.url : null
  return feed
}

// only what the feed carries: a summary-only feed's links stay hidden. every
// new link to an owner is checked on the real post
const feedMentions = async (target, feed, { opts, stats, knownFor }) => {
  const verified = []
  for (const owner of target.owners) {
    const known = await knownFor(owner)
    for (const mention of mentionCandidates(target.domain, feed.posts, owner, feed.url)) {
      if (known.has(mention)) continue
      const check = await verifyMention(mention, { ...opts, feedUrl: feed.url })
      if (opts.meter.refused) return { verified, finished: false }
      if (check.error) stats.errors.push({ domain: target.domain, error: `post: ${check.error}` })
      else if (check.verified) verified.push(mention)
      else stats.rejected++
    }
  }
  return { verified, finished: true }
}

// a feed unchanged since its last whole read is only asked "changed?", while
// it serves the same owners (a new one needs its links looked at) and was
// read whole within a day (a mention check that failed gets another go). one
// read daily or slower gets every other read whole, or it would never be asked
const FULL_READ_EVERY = DAY
const wholeEvery = pace => Math.max(FULL_READ_EVERY, 2 * pace)
const ownersKey = owners => {
  let hash = 5381
  for (const char of owners.join(' ')) hash = (hash * 33 + char.charCodeAt(0)) | 0
  return hash.toString(36)
}
const askFor = (blog, owners, pace, now) => {
  try {
    const cache = blog.feed_cache ? JSON.parse(blog.feed_cache) : null
    return cache && cache.owners === owners && now - cache.at < wholeEvery(pace) ? cache : null
  } catch { return null }
}

// one feed job. false if the run ran out partway
const readFeed = async (target, ctx) => {
  const { db, blogs, opts, stats, now, knownFor } = ctx
  const blog = blogs.get(target.domain)
  const owners = ownersKey(target.owners)
  const paceFor = lastPost => feedPace({ hop: target.hop, lastPost, feedEvery: ctx.feedEvery, now })
  const feed = await fetchFeedFor(blog, target, { ...opts, since: askFor(blog, owners, paceFor(blog.feed_last_post), now) })
  if (!feed) return false
  const nextFor = lastPost => now + paceFor(lastPost)

  // nothing new: no posts to look at, no tags to keep. just when to ask again
  if (feed.unchanged) {
    const next = nextFor(blog.feed_last_post)
    stats.feeds++
    Object.assign(blog, { feed_checked: now, feed_due: next })
    await db.prepare('UPDATE blogs SET feed_checked = ?, feed_due = ? WHERE domain = ?').bind(now, next, target.domain).run()
    return true
  }
  feed.posts = newestPosts(feed.posts)

  let found = { verified: [], finished: true }
  if (feed.error) stats.errors.push({ domain: target.domain, error: `feed: ${feed.error}` })
  else {
    found = await feedMentions(target, feed, ctx)
    await saveTags(db, tagRows(target.domain, feed.posts, feed.url, now))
  }

  // what we checked is kept even if we ran out partway through
  stats.saved += await saveMentions(db, found.verified)
  stats.verified += found.verified.length
  for (const mention of found.verified) (await knownFor(mention.toDomain)).add(mention)
  if (!found.finished) return false

  stats.feeds++
  const { status, error, code, lastPost } = feedStatus(feed, now)
  // a failed read says nothing about how often it posts: the last one we knew
  const next = nextFor(feed.error ? blog.feed_last_post : lastPost)
  // a failed read forgets what to ask, so the next one is whole
  const cache = !feed.error && feed.since ? JSON.stringify({ ...feed.since, owners, at: now }) : null
  Object.assign(blog, { feed_status: status, feed_error: error, feed_code: code ?? 0, feed_last_post: lastPost, feed_checked: now, feed_due: next, feed_url: feed.remember, feed_from: target.url, feed_cache: cache })
  // the live roll's title and newest post: a failed read keeps the last ones
  const newest = feed.newestPost || {}
  // where the feed says the blog lives, only on its own site
  const home = feed.home && bareHost(feed.home) === target.domain ? feed.home : null
  await db.prepare('UPDATE blogs SET feed_status = ?, feed_error = ?, feed_code = ?, feed_last_post = ?, feed_checked = ?, feed_due = ?, feed_url = ?, feed_from = ?, ' +
    'feed_title = COALESCE(?, feed_title), feed_home = COALESCE(?, feed_home), post_title = COALESCE(?, post_title), post_url = COALESCE(?, post_url), post_date = COALESCE(?, post_date), ' +
    // the feed's picture as it is now: one it dropped goes too
    'feed_image = CASE WHEN ? THEN ? ELSE feed_image END, feed_cache = ? WHERE domain = ?')
    .bind(status, error, code ?? 0, lastPost, now, next, feed.remember, target.url,
      feed.title || null, home, newest.url ? newest.title : null, newest.url || null, newest.date || null,
      feed.error ? 0 : 1, feed.image || null, cache, target.domain).run()
  return true
}

export const runQueue = async (realDb, { now = Date.now(), budget = 45, queries = 45, deadline = Infinity, domain, denied = new Set(), feedEvery = FEED_EVERY, rollEvery = ROLL_EVERY } = {}) => {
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
  const ctx = { db, blogs, opts, stats, now, denied, knownFor, feedEvery, rollEvery }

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
  const homes = new Map([...rolls(blogs, denied).values()].flat().map(entry => [entry.domain, entry.home]).reverse())
  await track(db, blogs, [...feeds.values()].map(feed => ({ domain: feed.domain, home: homes.get(feed.domain) })), now)

  // someone's own picks first: they fill live rolls. then oldest first
  const due = [...feeds.values()]
    .map(feed => ({ ...feed, due: blogs.get(feed.domain).feed_due }))
    .filter(feed => feed.due <= now)
    .sort((a, b) => a.hop - b.hop || oldestFirst(a, b))

  for (const target of due) {
    if (out(feedQueries(target))) return done()
    try {
      if (!await readFeed(target, ctx)) return done()
    } catch (err) {
      // one feed that blows up (a value too big to save, a bug on some odd
      // input) is marked broken and waits its turn, so it can't stall the rest
      stats.errors.push({ domain: target.domain, error: `feed: ${err.message}` })
      await db.prepare('UPDATE blogs SET feed_status = ?, feed_error = ?, feed_checked = ?, feed_due = ? WHERE domain = ?')
        .bind('error', `failed: ${err.message}`.slice(0, 200), now, now + feedEvery, target.domain).run()
    }
  }

  stats.idle = true
  return done()
}
