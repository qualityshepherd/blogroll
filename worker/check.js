// The submit page's check: is the tag there, what's on the roll, and is
// each feed readable. Done live, inside one request's fetch budget. A tag
// found quietly queues the blog; the tag is what does it, so nothing says so.
import { loadRoll, blogsOn } from './blogroll.js'
import { probeFeed } from './feeds.js'
import { feedStatus } from './feed-status.js'
import { register } from './queue.js'
import { colorPicker, mentionsPage, guestEntry } from './roll.js'
import { readPub, isPub } from './pubs.js'
import { mapPool, bareHost } from './utils.js'
import { getState, setState, bump, blogsIn, today } from './db.js'

export const CHECK_EVERY = 5 * 60000
// bump when a report's shape changes, so a deploy never serves an old one
const REPORT_VERSION = 17

const checkStatus = (feed, now) => feed.error === 'over budget' ? { status: 'unchecked', error: null, code: null, lastPost: null } : feedStatus(feed, now)

const cronReadings = async (db, domains) => new Map((await blogsIn(db, 'domain, feed_status, feed_error, feed_code, feed_last_post, feed_checked, feed_from, post_title, post_url, post_date, feed_image, registered', domains)).map(row => [row.domain, row]))

// the cron's last reading of this feed, from the address the roll lists now.
// however old: a cron running behind mustn't empty the check page's dots, and
// it keeps them current in the background (readings from before codes were
// stored don't count: no code to show)
const fresh = (row, url) => row?.feed_status && row.feed_checked && row.feed_from === url

// checksPerDay comes from the plan: every check is up to a budget of fetches
// to other people's sites, so the day has a ceiling across everyone
export const checkDomain = async (db, home, { now = Date.now(), budget = 45, checksPerDay = 420, domain: self, site } = {}) => {
  const domain = bareHost(home)
  const cacheKey = `check:${domain}`
  const cached = JSON.parse(await getState(db, cacheKey) || 'null')
  if (cached?.v === REPORT_VERSION && now - cached.at < CHECK_EVERY) return cached.report

  const base = { domain, home, link: null, error: null, roll: [], checkedAt: now }
  if (await bump(db, `checks:${today(now)}`) > checksPerDay) return { ...base, error: 'too many checks today, try tomorrow' }

  const meter = { used: 0, limit: budget }
  const opts = { meter, domain: self }
  const loaded = await loadRoll(home, opts)
  let report = { ...base, home: loaded.home, link: loaded.link, error: loaded.error }

  if (loaded.link) {
    const readings = await cronReadings(db, blogsOn(loaded.roll).map(blog => blog.domain))
    // picked in roll order, so each blog gets the color the live roll gives it
    const colorFor = colorPicker()
    const keyOf = blog => blog.guest ? blog.url : blog.domain
    const colors = new Map(loaded.roll.map(blog => [keyOf(blog), colorFor(keyOf(blog))]))
    const roll = await mapPool(loaded.roll, 6, async blog => {
      // a pub or notes is read right here, like any feed, and kept for the live roll
      if (isPub(blog)) {
        const peek = await readPub(db, blog, opts, now)
        return { ...await guestEntry(db, blog, { now, site }), url: blog.url, status: peek.error ? 'error' : 'ok', error: peek.error, code: null, lastPost: null, color: colors.get(keyOf(blog)), hasRoll: false }
      }
      // ours: never fetched, always readable
      if (blog.guest) return { ...await guestEntry(db, blog, { now, site }), url: blog.url, status: 'ok', error: null, code: null, lastPost: null, color: colors.get(keyOf(blog)), hasRoll: false }
      const row = readings.get(blog.domain)
      const seen = fresh(row, blog.url)
        ? { status: row.feed_status, error: row.feed_error, code: row.feed_code || null, lastPost: row.feed_last_post || null }
        : checkStatus(await probeFeed(blog.url, opts), now)
      // what they last wrote, as the cron has it: a preview of the live roll
      const post = row?.post_url && row.post_title ? { title: row.post_title, url: row.post_url, date: row.post_date } : null
      const page = mentionsPage(blog.url, site)
      return { domain: blog.domain, home: page || blog.home, url: blog.url, title: blog.title, ...seen, post, image: row?.feed_image || null, color: colors.get(blog.domain), hasRoll: row?.registered === 1, mentions: Boolean(page) }
    })
    await register(db, loaded.home, now)
    // keep the roll we just read, so the circle opml works right away; the cron
    // is still due now, and brings the friends' rolls in on its next run
    await db.prepare('UPDATE blogs SET roll_link = ?, roll = ?, roll_checked = ? WHERE domain = ?')
      .bind(loaded.link, JSON.stringify(loaded.roll), now, domain).run()
    report = { ...report, roll, skipped: loaded.skipped || 0, over: loaded.over || 0, profiles: loaded.profiles || 0 }
  }

  await setState(db, cacheKey, JSON.stringify({ v: REPORT_VERSION, at: now, report }))
  return report
}
