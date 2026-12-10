// The submit page's check: is the tag there, what's on the roll, and is
// each feed readable. Done live, inside one request's fetch budget. A tag
// found quietly queues the blog; the tag is what does it, so nothing says so.
import { loadRoll } from './blogroll.js'
import { loadFeed } from './feeds.js'
import { feedStatus } from './feed-status.js'
import { register, FEED_EVERY } from './queue.js'
import { mapPool } from './utils.js'

export const CHECK_EVERY = 5 * 60000
// every check is up to a budget of fetches to other people's sites
export const CHECKS_PER_DAY = 100

const state = async (db, key) => (await db.prepare('SELECT value FROM state WHERE key = ?').bind(key).first())?.value
const setState = (db, key, value) => db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  .bind(key, value).run()

const status = feed => feed.error === 'over budget' ? { status: 'unchecked', error: null } : feedStatus(feed)

// what the cron knows about each blog on the roll
const known = async (db, domains) => {
  if (!domains.length) return new Map()
  const { results } = await db.prepare(`SELECT domain, feed_status, feed_error, feed_checked FROM blogs WHERE domain IN (${domains.map(() => '?').join(',')})`)
    .bind(...domains).all()
  return new Map(results.map(r => [r.domain, r]))
}

// the cron read this feed recently enough to trust what it saw
const fresh = (row, now) => row?.feed_status && row.feed_checked && now - row.feed_checked < FEED_EVERY

export const checkDomain = async (db, home, { now = Date.now(), budget = 45, domain: self } = {}) => {
  const domain = new URL(home).host.replace(/^www\./, '')
  const cacheKey = `check:${domain}`
  const cached = JSON.parse(await state(db, cacheKey) || 'null')
  if (cached && now - cached.at < CHECK_EVERY) return cached.report

  const base = { domain, home, link: null, error: null, roll: [], checkedAt: now }
  const dayKey = `checks:${new Date(now).toISOString().slice(0, 10)}`
  const today = Number(await state(db, dayKey) || 0)
  if (today >= CHECKS_PER_DAY) return { ...base, error: 'too many checks today, try tomorrow' }
  await setState(db, dayKey, String(today + 1))

  const meter = { used: 0, limit: budget }
  const opts = { meter, domain: self }
  const r = await loadRoll(home, opts)
  let report = { ...base, home: r.home, link: r.link, error: r.error }

  if (r.link) {
    const rows = await known(db, r.roll.map(e => e.domain))
    const roll = await mapPool(r.roll, 6, async e => {
      const row = rows.get(e.domain)
      const seen = fresh(row, now)
        ? { status: row.feed_status, error: row.feed_error }
        : status(await loadFeed(e.url, opts))
      return { domain: e.domain, url: e.url, title: e.title, ...seen }
    })
    await register(db, r.home, now)
    report = { ...report, roll }
  }

  await setState(db, cacheKey, JSON.stringify({ at: now, report }))
  return report
}
