// The submit page's check: is the tag there, what's on the roll, and is
// each feed readable. Done live, inside one request's fetch budget. A tag
// found quietly queues the blog; the tag is what does it, so nothing says so.
import { loadRoll } from './blogroll.js'
import { probeFeed } from './feeds.js'
import { feedStatus } from './feed-status.js'
import { register } from './queue.js'
import { mapPool, bareHost } from './utils.js'
import { getState, setState, bump, blogsIn, today } from './db.js'

export const CHECK_EVERY = 5 * 60000
// bump when a report's shape changes, so a deploy never serves an old one
const REPORT_VERSION = 8

const status = (feed, now) => feed.error === 'over budget' ? { status: 'unchecked', error: null, code: null, lastPost: null } : feedStatus(feed, now)

// what the cron knows about each blog on the roll
const known = async (db, domains) => new Map((await blogsIn(db, 'domain, feed_status, feed_error, feed_code, feed_last_post, feed_checked, feed_from', domains)).map(r => [r.domain, r]))

// the cron's last reading of this feed, from the address the roll lists now.
// however old: a cron running behind mustn't empty the check page's dots, and
// it keeps them current in the background (readings from before codes were
// stored don't count: no code to show)
const fresh = (row, url) => row?.feed_status && row.feed_code != null && row.feed_checked && row.feed_from === url

// checksPerDay comes from the plan: every check is up to a budget of fetches
// to other people's sites, so the day has a ceiling across everyone
export const checkDomain = async (db, home, { now = Date.now(), budget = 45, checksPerDay = 420, domain: self } = {}) => {
  const domain = bareHost(home)
  const cacheKey = `check:${domain}`
  const cached = JSON.parse(await getState(db, cacheKey) || 'null')
  if (cached?.v === REPORT_VERSION && now - cached.at < CHECK_EVERY) return cached.report

  const base = { domain, home, link: null, error: null, roll: [], checkedAt: now }
  if (await bump(db, `checks:${today(now)}`) > checksPerDay) return { ...base, error: 'too many checks today, try tomorrow' }

  const meter = { used: 0, limit: budget }
  const opts = { meter, domain: self }
  const r = await loadRoll(home, opts)
  let report = { ...base, home: r.home, link: r.link, error: r.error }

  if (r.link) {
    const rows = await known(db, r.roll.map(e => e.domain))
    const roll = await mapPool(r.roll, 6, async e => {
      const row = rows.get(e.domain)
      const seen = fresh(row, e.url)
        ? { status: row.feed_status, error: row.feed_error, code: row.feed_code || null, lastPost: row.feed_last_post || null }
        : status(await probeFeed(e.url, opts), now)
      return { domain: e.domain, home: e.home, url: e.url, title: e.title, ...seen }
    })
    await register(db, r.home, now)
    // keep the roll we just read, so the circle opml works right away; the cron
    // is still due now, and brings the friends' rolls in on its next run
    await db.prepare('UPDATE blogs SET roll_link = ?, roll = ?, roll_checked = ? WHERE domain = ?')
      .bind(r.link, JSON.stringify(r.roll), now, domain).run()
    report = { ...report, roll, skipped: r.skipped || 0, over: r.over || 0 }
  }

  await setState(db, cacheKey, JSON.stringify({ v: REPORT_VERSION, at: now, report }))
  return report
}
