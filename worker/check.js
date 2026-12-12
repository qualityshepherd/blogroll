// The submit page's check: is the tag there, what's on the roll, and is
// each feed readable. Done live, inside one request's fetch budget. A tag
// found quietly queues the blog; the tag is what does it, so nothing says so.
import { loadRoll } from './blogroll.js'
import { probeFeed } from './feeds.js'
import { feedStatus } from './feed-status.js'
import { register, FEED_EVERY } from './queue.js'
import { mapPool } from './utils.js'

export const CHECK_EVERY = 5 * 60000
// bump when a report's shape changes, so a deploy never serves an old one
const REPORT_VERSION = 7

const state = async (db, key) => (await db.prepare('SELECT value FROM state WHERE key = ?').bind(key).first())?.value
const setState = (db, key, value) => db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  .bind(key, value).run()

const status = (feed, now) => feed.error === 'over budget' ? { status: 'unchecked', error: null, code: null, lastPost: null } : feedStatus(feed, now)

// what the cron knows about each blog on the roll
const known = async (db, domains) => {
  if (!domains.length) return new Map()
  const { results } = await db.prepare(`SELECT domain, feed_status, feed_error, feed_code, feed_last_post, feed_checked, feed_from FROM blogs WHERE domain IN (${domains.map(() => '?').join(',')})`)
    .bind(...domains).all()
  return new Map(results.map(r => [r.domain, r]))
}

// the cron read this feed recently enough to trust what it saw, from the
// address the roll lists now (readings from before codes were stored don't
// count: no code to show)
const fresh = (row, url, now) => row?.feed_status && row.feed_code != null && row.feed_checked && now - row.feed_checked < FEED_EVERY && row.feed_from === url

// checksPerDay comes from the plan: every check is up to a budget of fetches
// to other people's sites, so the day has a ceiling across everyone
export const checkDomain = async (db, home, { now = Date.now(), budget = 45, checksPerDay = 420, domain: self } = {}) => {
  const domain = new URL(home).host.replace(/^www\./, '')
  const cacheKey = `check:${domain}`
  const cached = JSON.parse(await state(db, cacheKey) || 'null')
  if (cached?.v === REPORT_VERSION && now - cached.at < CHECK_EVERY) return cached.report

  const base = { domain, home, link: null, error: null, roll: [], checkedAt: now }
  const dayKey = `checks:${new Date(now).toISOString().slice(0, 10)}`
  // count and read back in one step: checks landing together each see the others
  const row = await db.prepare("INSERT INTO state (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value")
    .bind(dayKey).first()
  if (Number(row.value) > checksPerDay) return { ...base, error: 'too many checks today, try tomorrow' }

  const meter = { used: 0, limit: budget }
  const opts = { meter, domain: self }
  const r = await loadRoll(home, opts)
  let report = { ...base, home: r.home, link: r.link, error: r.error }

  if (r.link) {
    const rows = await known(db, r.roll.map(e => e.domain))
    const roll = await mapPool(r.roll, 6, async e => {
      const row = rows.get(e.domain)
      const seen = fresh(row, e.url, now)
        ? { status: row.feed_status, error: row.feed_error, code: row.feed_code || null, lastPost: row.feed_last_post || null }
        : status(await probeFeed(e.url, opts), now)
      return { domain: e.domain, home: e.home, url: e.url, title: e.title, ...seen }
    })
    await register(db, r.home, now)
    // keep the roll we just read, so the circle opml works right away; the cron
    // is still due now, and brings the friends' rolls in on its next run
    await db.prepare('UPDATE blogs SET roll_link = ?, roll = ?, roll_checked = ? WHERE domain = ?')
      .bind(r.link, JSON.stringify(r.roll), now, domain).run()
    report = { ...report, roll, skipped: r.skipped || 0 }
  }

  await setState(db, cacheKey, JSON.stringify({ v: REPORT_VERSION, at: now, report }))
  return report
}
