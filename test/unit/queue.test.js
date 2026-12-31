import { unit as test } from '../testpup.js'
import { register, runQueue, queueState, toBlogs, feedPace, ROLL_EVERY, FEED_EVERY } from '../../worker/queue.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'
import { parseDenied } from '../../worker/denied.js'

const NOW = Date.parse('2026-12-10T12:00:00Z')
// a full post, so the feed reads as full text rather than excerpts
const FULL = '<p>' + 'word '.repeat(160) + '</p>'
const HOUR = 3600000

// node:sqlite rows have no prototype; spread them so deepEqual compares values
const mentions = db => rows(db, 'SELECT from_domain, from_post, to_domain, to_url FROM mentions ORDER BY id').map(row => ({ ...row }))
const from = (db, to) => mentions(db).filter(mention => !to || mention.to_domain === to).map(mention => mention.from_domain)

// run until nothing is due, like a cron that keeps firing at the same moment
const drain = async (db, opts = {}) => {
  const runs = []
  do runs.push(await runQueue(db, { now: NOW, budget: 1000, ...opts }))
  while (!runs.at(-1).idle && runs.length < 100)
  return runs
}

// alice lists bob. bob is on blogroll and lists carol. both link alice.
const pals = () => ({
  alice: { roll: ['bob'] },
  bob: { roll: ['carol'], posts: [{ slug: 'hi-alice', links: [{ to: 'alice', path: '/posts/1' }] }] },
  carol: { posts: [{ slug: 'me-too', links: ['alice'] }] }
})

const setup = async (blogs, owners = ['alice']) => {
  const web = await makeWeb(blogs)
  const db = makeDb()
  for (const owner of owners) await register(db, web.home(owner), NOW)
  return { web, db }
}

// register

test('register: a new owner is due now', async t => {
  const db = makeDb()
  await register(db, 'https://a.com/', NOW)
  await register(db, 'https://a.com/', NOW)
  t.deepEqual(rows(db, 'SELECT domain, home, registered, roll_due, feed_due FROM blogs').map(row => ({ ...row })),
    [{ domain: 'a.com', home: 'https://a.com/', registered: 1, roll_due: NOW, feed_due: NOW }])
})

test('register: a friend we already track becomes an owner, due now', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    await register(db, web.home('bob'), NOW + HOUR)
    t.deepEqual(rows(db, 'SELECT registered, roll_due FROM blogs WHERE domain = ?', web.domain('bob')).map(row => ({ ...row })),
      [{ registered: 1, roll_due: NOW + HOUR }])
  } finally { await web.close() }
})

// the circle rules, through the queue

test('queue: hop 0 and hop 1 mentions are found, checked, stored', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    t.deepEqual(mentions(db), [
      { from_domain: web.domain('bob'), from_post: web.post('bob', 'hi-alice'), to_domain: web.domain('alice'), to_url: `${web.home('alice')}posts/1` },
      { from_domain: web.domain('carol'), from_post: web.post('carol', 'me-too'), to_domain: web.domain('alice'), to_url: web.home('alice') }
    ])
  } finally { await web.close() }
})

test('queue: listing you is not a way in, and costs us nothing', async t => {
  const { web, db } = await setup({ ...pals(), dave: { roll: ['alice'], posts: [{ links: ['alice'] }] } })
  try {
    await drain(db)
    t.falsy(from(db).includes(web.domain('dave')))
    t.deepEqual(web.hitsFor('dave'), [])
  } finally { await web.close() }
})

test('queue: never hop 2, never even fetched', async t => {
  const blogs = pals()
  blogs.carol.roll = ['dan']
  blogs.dan = { posts: [{ links: ['alice'] }] }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.falsy(from(db).includes(web.domain('dan')))
    t.deepEqual(web.hitsFor('dan'), [])
    t.falsy(web.hitsFor('carol').some(hit => hit.endsWith('/') || hit.endsWith('.opml')))
  } finally { await web.close() }
})

test('queue: a feed that claims a link the page does not have is rejected', async t => {
  const blogs = pals()
  blogs.bob.posts = [{ slug: 'liar', text: FULL, links: [], feedLinks: ['alice'] }]
  const { web, db } = await setup(blogs)
  try {
    const runs = await drain(db)
    t.deepEqual(from(db), [web.domain('carol')])
    t.is(runs.reduce((sum, run) => sum + run.rejected, 0), 1)
  } finally { await web.close() }
})

test('queue: a feed cannot speak for a post on another blog', async t => {
  const blogs = pals()
  blogs.bob.posts = [{ url: 'http://elsewhere.localhost/post', links: ['alice'] }]
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.deepEqual(from(db), [web.domain('carol')])
  } finally { await web.close() }
})

test('queue: a summary-only feed is never read past: no post pages, only what the feed carries', async t => {
  const blogs = pals()
  blogs.bob.truncated = true
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.is(web.hitsFor('bob').filter(hit => hit.includes('/posts/')).length, 0)
    t.deepEqual(from(db), [web.domain('carol')])
  } finally { await web.close() }
})
test('queue: a friend with no tag is looked at once, a friend with one every day', async t => {
  const blogs = { alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ text: FULL }] }, carol: { roll: ['dan'], posts: [{ text: FULL }] }, dan: {} }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    const homeHits = name => web.hitsFor(name).filter(hit => hit.endsWith('/')).length
    t.deepEqual([homeHits('bob'), homeHits('carol')], [1, 1])
    await drain(db, { now: NOW + 3 * ROLL_EVERY })
    t.deepEqual([homeHits('bob'), homeHits('carol')], [1, 2])
  } finally { await web.close() }
})

// the check page (or a stranger asking for their mentions) looks again right away
test('queue: a friend with no tag who registers is looked at again', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: { posts: [{ text: FULL }] } }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    blogs.bob.roll = ['alice']
    await register(db, web.home('bob'), NOW + ROLL_EVERY)
    await drain(db, { now: NOW + ROLL_EVERY })
    t.ok(rows(db, 'SELECT roll_link FROM blogs WHERE domain = ?', web.domain('bob'))[0].roll_link)
  } finally { await web.close() }
})

// the blogs on someone's roll fill their live roll and most mentions: every 6
// hours. friends of friends only ever mention: every 12 is blog speed
test('queue: a roll\'s own blogs are read every 6 hours, friends of friends every 12', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    const feedHits = name => web.hitsFor(name).filter(hit => hit.endsWith('/feed.xml')).length
    t.deepEqual([feedHits('bob'), feedHits('carol')], [1, 1])
    await drain(db, { now: NOW + FEED_EVERY + 1 })
    t.deepEqual([feedHits('bob'), feedHits('carol')], [2, 1])
    await drain(db, { now: NOW + 2 * FEED_EVERY + 1 })
    t.deepEqual([feedHits('bob'), feedHits('carol')], [3, 2])
  } finally { await web.close() }
})

// paid can afford a fresher live roll: the pace comes from the plan
test('queue: a faster plan reads a roll\'s own blogs every hour, friends of friends every 2', async t => {
  const { web, db } = await setup(pals())
  try {
    const feedHits = name => web.hitsFor(name).filter(hit => hit.endsWith('/feed.xml')).length
    await drain(db, { feedEvery: HOUR })
    await drain(db, { now: NOW + HOUR + 1, feedEvery: HOUR })
    t.deepEqual([feedHits('bob'), feedHits('carol')], [2, 1])
    await drain(db, { now: NOW + 2 * HOUR + 1, feedEvery: HOUR })
    t.deepEqual([feedHits('bob'), feedHits('carol')], [3, 2])
  } finally { await web.close() }
})

// paid re-reads rolls sooner too: a blog added to a roll counts in hours, not a day
test('queue: a faster plan re-reads rolls every 6 hours', async t => {
  const { web, db } = await setup(pals())
  try {
    const checked = () => rows(db, 'SELECT roll_checked FROM blogs WHERE domain = ?', web.domain('alice'))[0].roll_checked
    await drain(db, { rollEvery: 6 * HOUR })
    t.is(checked(), NOW)
    await drain(db, { now: NOW + 6 * HOUR + 1, rollEvery: 6 * HOUR })
    t.is(checked(), NOW + 6 * HOUR + 1)
  } finally { await web.close() }
})

// on one roll and a friend of a friend for another: the roll wins
test('queue: a blog that is anyone\'s own pick gets the 6 hour pace', async t => {
  const blogs = { ...pals(), dave: { roll: ['carol'] } }
  const { web, db } = await setup(blogs, ['alice', 'dave'])
  try {
    await drain(db)
    await drain(db, { now: NOW + FEED_EVERY + 1 })
    t.is(web.hitsFor('carol').filter(hit => hit.endsWith('/feed.xml')).length, 2)
  } finally { await web.close() }
})

// when there isn't room for both, the live rolls come first
test('queue: a roll\'s own blogs go before friends of friends when both are due', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    // carol has waited longer: oldest-first alone would pick her
    db.sqlite.prepare('UPDATE blogs SET feed_due = ? WHERE domain = ?').run(NOW, web.domain('carol'))
    const later = NOW + 3 * FEED_EVERY
    await runQueue(db, { now: later, budget: 1 })
    t.deepEqual([web.hitsFor('bob').filter(hit => hit.endsWith('/feed.xml')).length, web.hitsFor('carol').filter(hit => hit.endsWith('/feed.xml')).length], [2, 1])
  } finally { await web.close() }
})

// mentions and tags only count going forward: a feed's newest 42 are plenty,
// and a feed carrying hundreds still finishes
test('queue: only a feed\'s newest 42 posts are looked at', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: { posts: Array.from({ length: 50 }, (unused, i) => ({ slug: `p${i}`, text: FULL, links: ['alice'] })) } }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.is(from(db, web.domain('alice')).length, 42)
    t.ok(rows(db, 'SELECT feed_checked FROM blogs WHERE domain = ?', web.domain('bob'))[0].feed_checked)
  } finally { await web.close() }
})
test('queue: a feed that blows up is marked broken and the rest still get read', async t => {
  const blogs = { alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ title: 'x'.repeat(2100000), text: FULL }] }, carol: { posts: [{ text: FULL }] } }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    const row = name => rows(db, 'SELECT feed_status, feed_due FROM blogs WHERE domain = ?', web.domain(name))[0]
    t.is(row('carol').feed_status, 'ok')
    t.is(row('bob').feed_status, 'error')
    t.ok(row('bob').feed_due > NOW)
  } finally { await web.close() }
})

test('queue: a feed whose address moved still counts, and is marked moved', async t => {
  const blogs = pals()
  blogs.bob.redirect = { '/old.xml': ['/feed.xml', 301] }
  const { web, db } = await setup(blogs)
  try {
    web.blogs.alice.rollLink = `data:,${encodeURIComponent(`${web.home('bob')}old.xml`)}`
    await drain(db)
    t.ok(from(db).includes(web.domain('bob')))
    t.deepEqual({ ...rows(db, 'SELECT feed_status, feed_code FROM blogs WHERE domain = ?', web.domain('bob'))[0] }, { feed_status: 'moved', feed_code: 301 })
  } finally { await web.close() }
})

test('queue: mentions of other blogs are not alice\'s business', async t => {
  const blogs = pals()
  blogs.bob.posts = [{ links: ['carol'] }]
  blogs.carol.posts = []
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.deepEqual(mentions(db), [])
  } finally { await web.close() }
})

// asking "changed?": a feed's server says no with a 304 and no body. fixed
// dates, so the feed (and its etag) only changes when its posts do
const STEADY = 'Tue, 01 Dec 2026 00:00:00 GMT'
const steady = (links, categories = []) => ({ etag: true, posts: [{ slug: 'hi', date: STEADY, text: FULL, links, categories }] })
const feedRow = (db, web, name) => ({ ...rows(db, 'SELECT feed_status, feed_due FROM blogs WHERE domain = ?', web.domain(name))[0] })

test('queue: an unchanged feed is only asked, and nothing in it is read again', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: steady([{ to: 'alice', path: '/posts/1' }], ['rss']) }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    const tags = rows(db, 'SELECT tag, post FROM tags').map(row => ({ ...row }))
    const later = NOW + FEED_EVERY
    const changesBefore = db.changes
    await drain(db, { now: later })
    t.deepEqual(web.unchangedHits.filter(hit => hit.startsWith(web.domain('bob'))), [`${web.domain('bob')}/feed.xml`])
    t.deepEqual(from(db, web.domain('alice')), [web.domain('bob')])
    t.deepEqual(rows(db, 'SELECT tag, post FROM tags').map(row => ({ ...row })), tags)
    t.deepEqual(feedRow(db, web, 'bob'), { feed_status: 'ok', feed_due: later + FEED_EVERY })
    // one row touched per feed asked: its next due time. no tag rows, no mentions
    t.ok(db.changes - changesBefore <= 2)
  } finally { await web.close() }
})

test('queue: a new owner whose circle takes in an unchanged feed gets it read in full', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: steady(['carol']), carol: { roll: ['bob'] } }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.deepEqual(from(db, web.domain('carol')), [])
    await register(db, web.home('carol'), NOW + HOUR)
    await drain(db, { now: NOW + FEED_EVERY })
    t.deepEqual(from(db, web.domain('carol')), [web.domain('bob')])
  } finally { await web.close() }
})

test('queue: an unchanged feed is still read in full once a day', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: steady([]) }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    for (let step = 1; step <= 4; step++) await drain(db, { now: NOW + step * FEED_EVERY })
    const asked = web.unchangedHits.filter(hit => hit.startsWith(web.domain('bob'))).length
    const read = web.hitsFor('bob').filter(hit => hit.endsWith('/feed.xml')).length
    t.is(asked, 3)
    t.is(read, 5)
  } finally { await web.close() }
})

test('queue: a feed that failed forgets what to ask, so the next read is whole', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: steady([]) }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    web.blogs.bob.status = { '/feed.xml': 500 }
    await drain(db, { now: NOW + FEED_EVERY })
    web.blogs.bob.status = {}
    await drain(db, { now: NOW + 2 * FEED_EVERY })
    t.deepEqual(web.unchangedHits, [])
    t.is(feedRow(db, web, 'bob').feed_status, 'ok')
  } finally { await web.close() }
})

// a feed is read as often as it posts: a busy one at the plan's pace, a quiet
// one less, a dead one weekly. friends of friends are never faster than half pace
const daysAgo = days => new Date(NOW - days * 24 * HOUR).toISOString()

test('feedPace: a blog that posted this week keeps the plan\'s pace', t => {
  t.is(feedPace({ hop: 0, lastPost: daysAgo(2), feedEvery: HOUR, now: NOW }), HOUR)
  t.is(feedPace({ hop: 1, lastPost: daysAgo(2), feedEvery: HOUR, now: NOW }), 2 * HOUR)
})

test('feedPace: the quieter a blog, the less often it\'s read', t => {
  t.is(feedPace({ hop: 0, lastPost: daysAgo(10), feedEvery: HOUR, now: NOW }), 6 * HOUR)
  t.is(feedPace({ hop: 0, lastPost: daysAgo(100), feedEvery: HOUR, now: NOW }), 24 * HOUR)
  t.is(feedPace({ hop: 0, lastPost: daysAgo(800), feedEvery: HOUR, now: NOW }), 7 * 24 * HOUR)
})

test('feedPace: quiet never reads faster than the plan allows', t => {
  t.is(feedPace({ hop: 0, lastPost: daysAgo(10), feedEvery: 6 * HOUR, now: NOW }), 6 * HOUR)
  t.is(feedPace({ hop: 1, lastPost: daysAgo(10), feedEvery: 6 * HOUR, now: NOW }), 12 * HOUR)
})

test('feedPace: a feed with no dates isn\'t quiet, it just doesn\'t say', t => {
  t.is(feedPace({ hop: 0, lastPost: null, feedEvery: HOUR, now: NOW }), HOUR)
})

test('queue: a blog quiet for months is read daily, and stays so while it says nothing new', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: { etag: true, posts: [{ slug: 'old', date: new Date(NOW - 100 * 24 * HOUR).toUTCString(), text: FULL }] } }
  const { web, db } = await setup(blogs)
  try {
    await drain(db, { feedEvery: HOUR })
    t.is(feedRow(db, web, 'bob').feed_due, NOW + 24 * HOUR)
    await drain(db, { now: NOW + 24 * HOUR, feedEvery: HOUR })
    t.deepEqual(web.unchangedHits, [`${web.domain('bob')}/feed.xml`])
    t.is(feedRow(db, web, 'bob').feed_due, NOW + 48 * HOUR)
    // every other daily read is whole, so a failed mention check still gets another go
    await drain(db, { now: NOW + 48 * HOUR, feedEvery: HOUR })
    t.is(web.unchangedHits.length, 1)
  } finally { await web.close() }
})

test('queue: a quiet blog that posts again is back at full pace on its next read', async t => {
  const blogs = { alice: { roll: ['bob'] }, bob: { posts: [{ slug: 'old', date: new Date(NOW - 100 * 24 * HOUR).toUTCString(), text: FULL }] } }
  const { web, db } = await setup(blogs)
  try {
    await drain(db, { feedEvery: HOUR })
    web.blogs.bob.posts = [{ slug: 'new', date: new Date(NOW + 23 * HOUR).toUTCString(), text: FULL }, ...web.blogs.bob.posts]
    await drain(db, { now: NOW + 24 * HOUR, feedEvery: HOUR })
    t.is(feedRow(db, web, 'bob').feed_due, NOW + 25 * HOUR)
  } finally { await web.close() }
})

// scheduling

test('queue: nothing due, nothing fetched', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    const before = web.hits.length
    const [run] = await drain(db, { now: NOW + HOUR })
    t.is(web.hits.length, before)
    t.is(run.idle, true)
  } finally { await web.close() }
})

test('queue: feeds come back around before rolls do', async t => {
  t.ok(FEED_EVERY < ROLL_EVERY)
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    web.hits.length = 0
    await drain(db, { now: NOW + FEED_EVERY })
    t.ok(web.hits.some(hit => hit.endsWith('/feed.xml')))
    t.falsy(web.hits.some(hit => hit.endsWith('/') || hit.endsWith('.opml')))
  } finally { await web.close() }
})

test('queue: a second pass does not double up or re-check posts', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    const pageHits = () => web.hits.filter(hit => hit.includes('/posts/')).length
    const before = pageHits()
    const runs = await drain(db, { now: NOW + FEED_EVERY })
    t.is(mentions(db).length, 2)
    t.is(runs.reduce((sum, run) => sum + run.saved, 0), 0)
    t.is(pageHits(), before)
  } finally { await web.close() }
})

test('queue: a new post shows up on the next feed pass', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    web.blogs.bob.posts.unshift({ slug: 'again', links: ['alice'] })
    await drain(db, { now: NOW + FEED_EVERY })
    t.deepEqual(from(db), [web.domain('bob'), web.domain('carol'), web.domain('bob')])
  } finally { await web.close() }
})

// rolls change

test('queue: drop a friend and their feed stops being fetched', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    web.blogs.alice.roll = []
    web.hits.length = 0
    await drain(db, { now: NOW + ROLL_EVERY })
    t.deepEqual(web.hitsFor('bob'), [])
    t.deepEqual(web.hitsFor('carol'), [])
  } finally { await web.close() }
})

test('queue: pull the tag and you are off blogroll', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    delete web.blogs.alice.roll
    web.hits.length = 0
    await drain(db, { now: NOW + ROLL_EVERY })
    t.deepEqual(web.hits, [`${web.domain('alice')}/`])
  } finally { await web.close() }
})

test('queue: a homepage that is down keeps the last roll we read', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    web.blogs.alice.status = { '/': 500 }
    web.blogs.bob.posts.unshift({ slug: 'still-here', links: ['alice'] })
    const runs = await drain(db, { now: NOW + ROLL_EVERY })
    t.ok(from(db).filter(domain => domain === web.domain('bob')).length === 2)
    t.ok(runs.some(run => run.errors.some(failure => failure.domain === web.domain('alice') && failure.error === 'roll: homepage: http 500')))
  } finally { await web.close() }
})

test('queue: a friend whose homepage is down is just hop 0', async t => {
  const blogs = pals()
  blogs.bob.status = { '/': 503 }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.deepEqual(from(db), [web.domain('bob')])
  } finally { await web.close() }
})

test('queue: one broken feed does not stop the rest', async t => {
  const blogs = pals()
  blogs.bob.status = { '/feed.xml': 500 }
  const { web, db } = await setup(blogs)
  try {
    const runs = await drain(db)
    t.deepEqual(from(db), [web.domain('carol')])
    t.ok(runs.some(run => run.errors.some(failure => failure.domain === web.domain('bob') && failure.error === 'feed: http 500')))
  } finally { await web.close() }
})

test('queue: our own homepage down on the first try, nothing else happens', async t => {
  const blogs = pals()
  blogs.alice.status = { '/': 500 }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.deepEqual(web.hits, [`${web.domain('alice')}/`])
  } finally { await web.close() }
})

// sharing

test('queue: a feed two owners share is fetched once per pass', async t => {
  const blogs = {
    alice: { roll: ['bob'] },
    erin: { roll: ['bob'] },
    bob: { posts: [{ slug: 'both', links: ['alice', 'erin'] }] }
  }
  const { web, db } = await setup(blogs, ['alice', 'erin'])
  try {
    await drain(db)
    t.is(web.hitsFor('bob').filter(hit => hit.endsWith('/feed.xml')).length, 1)
    t.deepEqual(from(db, web.domain('alice')), [web.domain('bob')])
    t.deepEqual(from(db, web.domain('erin')), [web.domain('bob')])
  } finally { await web.close() }
})

// budget and deadline

test('queue: a run never spends more than its budget', async t => {
  const { web, db } = await setup(pals())
  try {
    const runs = await drain(db, { budget: 3 })
    t.ok(runs.every(run => run.used <= 3))
    t.ok(runs.length > 1)
    t.deepEqual(from(db), [web.domain('bob'), web.domain('carol')])
  } finally { await web.close() }
})

test('queue: running out mid-feed loses nothing, the feed stays due', async t => {
  const blogs = pals()
  blogs.bob.posts = [1, 2, 3, 4].map(num => ({ slug: `p${num}`, links: [{ to: 'alice', path: `/posts/${num}` }] }))
  const { web, db } = await setup(blogs)
  try {
    await drain(db, { budget: 4 })
    t.is(from(db).filter(domain => domain === web.domain('bob')).length, 4)
  } finally { await web.close() }
})

test('queue: past the deadline, nothing starts', async t => {
  const { web, db } = await setup(pals())
  try {
    const run = await runQueue(db, { now: NOW, budget: 1000, deadline: Date.now() - 1 })
    t.is(run.used, 0)
    t.deepEqual(web.hits, [])
  } finally { await web.close() }
})

test('queue: a run never makes more D1 queries than its budget', async t => {
  const blogs = { alice: { roll: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'] } }
  for (let i = 1; i <= 6; i++) blogs[`b${i}`] = { roll: [], posts: [{ links: ['alice'] }] }
  const { web, db } = await setup(blogs)
  try {
    let runs = 0
    let run
    do {
      const before = db.queries
      run = await runQueue(db, { now: NOW, budget: 1000, queries: 6 })
      t.ok(db.queries - before <= 6, `run ${runs} made ${db.queries - before} queries`)
    } while (!run.idle && ++runs < 100)
    t.is(from(db).length, 6)
  } finally { await web.close() }
})

test('queue: lag is how late the most overdue feed is', async t => {
  const { web, db } = await setup(pals())
  try {
    await runQueue(db, { now: NOW, budget: 2 })
    const run = await runQueue(db, { now: NOW + 7 * HOUR, budget: 2 })
    t.is(run.lagMs, 7 * HOUR)
    const runs = await drain(db, { now: NOW + 7 * HOUR })
    t.is(runs.at(-1).lagMs, 0)
  } finally { await web.close() }
})

test('queue: a home guessed as https moves to http when only http answers', async t => {
  const web = await makeWeb(pals())
  const db = makeDb()
  try {
    await register(db, web.home('alice').replace('http:', 'https:'), NOW)
    await drain(db)
    t.is(rows(db, 'SELECT home FROM blogs WHERE domain = ?', web.domain('alice'))[0].home, web.home('alice'))
    t.deepEqual(from(db), [web.domain('bob'), web.domain('carol')])
  } finally { await web.close() }
})

test('queue: each feed read leaves its status behind for the check page', async t => {
  const full = '<p>' + 'word '.repeat(160) + '</p>'
  const blogs = {
    alice: { roll: ['good', 'excerpts', 'quiet', 'broken'] },
    good: { posts: [{ text: full }] },
    excerpts: { posts: [{ text: '<p>A teaser.</p>' }] },
    quiet: { posts: [] },
    broken: { status: { '/feed.xml': 500 } }
  }
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    const got = Object.fromEntries(rows(db, 'SELECT domain, feed_status, feed_error, feed_code FROM blogs WHERE feed_checked IS NOT NULL').map(row => [row.domain, [row.feed_status, row.feed_error, row.feed_code]]))
    t.deepEqual(got, {
      [web.domain('good')]: ['ok', null, 200],
      [web.domain('excerpts')]: ['ok', null, 200],
      [web.domain('quiet')]: ['empty', null, 200],
      [web.domain('broken')]: ['error', 'http 500', 500]
    })
  } finally { await web.close() }
})

test('queue: a friend whose blog is a js app still mentions you, from their own feed', async t => {
  const blogs = pals()
  blogs.bob.posts = [{ slug: 'spa', text: FULL, links: [], feedLinks: ['alice'], page: '<html><body><div id="app">Loading…</div><script src="/app.js"></script></body></html>' }]
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    t.deepEqual(from(db), [web.domain('bob'), web.domain('carol')])
  } finally { await web.close() }
})

// the operator's kill switch: assets/denied.txt

test('queue: a denied blog is never fetched, never counted, and brings nobody in', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db, { denied: parseDenied(web.domain('bob')) })
    t.deepEqual(web.hitsFor('bob'), [])
    t.deepEqual(web.hitsFor('carol'), [])
    t.deepEqual(mentions(db), [])
  } finally { await web.close() }
})

test('queue: a denied owner is skipped entirely', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db, { denied: parseDenied(web.domain('alice')) })
    t.deepEqual(web.hits, [])
  } finally { await web.close() }
})

test('queue: a friend who stopped posting a year ago is marked dormant', async t => {
  const blogs = pals()
  blogs.bob.posts = [{ text: FULL, date: new Date(NOW - 400 * 86400000).toUTCString() }]
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    const row = rows(db, 'SELECT feed_status, feed_last_post FROM blogs WHERE domain = ?', web.domain('bob'))[0]
    t.is(row.feed_status, 'dormant')
    t.is(row.feed_last_post.slice(0, 10), new Date(NOW - 400 * 86400000).toISOString().slice(0, 10))
  } finally { await web.close() }
})

test('queue: a friend listed by their feed url still brings their friends in', async t => {
  const blogs = pals()
  const { web, db } = await setup(blogs)
  try {
    // alice's roll points htmlUrl at bob'state feed instead of his homepage
    const roll = `<opml version="2.0"><body><outline text="bob" xmlUrl="${web.feed('bob')}" htmlUrl="${web.feed('bob')}"/></body></opml>`
    web.blogs.alice.rollLink = `data:text/x-opml,${encodeURIComponent(roll)}`
    await drain(db)
    t.ok(from(db).includes(web.domain('carol')))
  } finally { await web.close() }
})

// npm run queue: what the cron would work on right now, counted the way it counts

const stateOf = async (db, now) => queueState(toBlogs(rows(db, 'SELECT * FROM blogs')), now)

test('queueState: a fresh owner has everything due, a drained queue nothing', async t => {
  const { web, db } = await setup(pals())
  try {
    t.deepEqual(await stateOf(db, NOW), { rollsDue: 1, rolls: 1, feedsDue: 0, feeds: 0, oldestRollMs: 0, oldestFeedMs: 0, freePerDay: 1 })
    await drain(db)
    t.deepEqual(await stateOf(db, NOW), { rollsDue: 0, rolls: 2, feedsDue: 0, feeds: 2, oldestRollMs: 0, oldestFeedMs: 0, freePerDay: 8 })
  } finally { await web.close() }
})

// on paid the cron runs fast, so its fetches say nothing about free: this is
// what free's pace would take. bob 4 a day, carol 2, a roll each a day
test('queueState: what a day would take at free\'s pace', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    t.is((await stateOf(db, NOW)).freePerDay, 4 + 2 + 2)
  } finally { await web.close() }
})

test('queueState: a quiet blog counts at its own pace', async t => {
  const blogs = pals()
  blogs.carol.posts = [{ slug: 'old', date: new Date(NOW - 100 * 24 * HOUR).toUTCString(), links: ['alice'] }]
  const { web, db } = await setup(blogs)
  try {
    await drain(db)
    // bob 4 a day, carol once (quiet for months), a roll each a day
    t.is((await stateOf(db, NOW)).freePerDay, 4 + 1 + 2)
  } finally { await web.close() }
})

test('queueState: feeds come due again, and it says how long the oldest has waited', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    // bob is alice's own pick, back every 6 hours; carol, a friend of a friend, every 12
    const state = await stateOf(db, NOW + FEED_EVERY + 2 * HOUR)
    t.is(state.feedsDue, 1)
    t.is(state.oldestFeedMs, 2 * HOUR)
  } finally { await web.close() }
})

test('queueState: blogs that dropped out of every circle are not counted', async t => {
  const { web, db } = await setup(pals())
  try {
    await drain(db)
    web.blogs.alice.roll = []
    await drain(db, { now: NOW + ROLL_EVERY })
    const state = await stateOf(db, NOW + 3 * ROLL_EVERY)
    t.deepEqual([state.feeds, state.feedsDue], [0, 0])
  } finally { await web.close() }
})

// a roll that lists home pages costs a fetch to find each feed. the feed it
// found is kept, so after the first read a feed is one fetch, not two

const textPals = () => {
  const blogs = pals()
  blogs.bob.rollFormat = 'text'
  return blogs
}
const homeHits = (web, name) => web.hitsFor(name).filter(hit => hit.endsWith('/')).length

test('queue: a feed found from a home page is remembered, so the home page isn\'t fetched again', async t => {
  const { web, db } = await setup(textPals())
  try {
    await drain(db)
    t.is(homeHits(web, 'carol'), 1)
    t.is(rows(db, 'SELECT feed_url FROM blogs WHERE domain = ?', web.domain('carol'))[0].feed_url, web.feed('carol'))
    await drain(db, { now: NOW + 2 * FEED_EVERY + HOUR })
    t.is(homeHits(web, 'carol'), 1)
    t.is(web.hitsFor('carol').filter(hit => hit.endsWith('/feed.xml')).length, 2)
  } finally { await web.close() }
})

test('queue: a remembered feed that stops working is looked for again, then forgotten', async t => {
  const { web, db } = await setup(textPals())
  try {
    await drain(db)
    web.blogs.carol.status = { '/feed.xml': 410 }
    await drain(db, { now: NOW + 2 * FEED_EVERY + HOUR })
    t.is(homeHits(web, 'carol'), 2)
    const carol = rows(db, 'SELECT feed_url, feed_status FROM blogs WHERE domain = ?', web.domain('carol'))[0]
    t.deepEqual([carol.feed_url, carol.feed_status], [null, 'error'])
  } finally { await web.close() }
})

test('queue: a remembered feed keeps saying the roll\'s address moved', async t => {
  const blogs = textPals()
  blogs.carol.redirect = { '/old/': ['/', 301] }
  const { web, db } = await setup(blogs)
  try {
    web.blogs.bob.rollLink = `data:,${encodeURIComponent(`${web.home('carol')}old/`)}`
    await drain(db)
    t.is(rows(db, 'SELECT feed_status FROM blogs WHERE domain = ?', web.domain('carol'))[0].feed_status, 'moved')
    await drain(db, { now: NOW + FEED_EVERY + HOUR })
    t.is(rows(db, 'SELECT feed_status FROM blogs WHERE domain = ?', web.domain('carol'))[0].feed_status, 'moved')
  } finally { await web.close() }
})

// guests are this blogroll's own feeds: kept on the roll, never fetched, and
// nobody's friend, so they can't mention anyone or bring anyone in
test('queue: a guest on a roll is kept, never fetched, and isn\'t a friend', async t => {
  const blogs = pals()
  const { web, db } = await setup(blogs)
  try {
    const lines = [web.home('bob'), 'https://blogroll.example/mentions/alice.example.xml', 'https://blogroll.example/tags/rss.xml'].join('\n')
    web.blogs.alice.rollLink = `data:,${encodeURIComponent(lines)}`
    await drain(db, { domain: 'blogroll.example' })
    const roll = JSON.parse(rows(db, 'SELECT roll FROM blogs WHERE domain = ?', web.domain('alice'))[0].roll)
    t.deepEqual(roll.map(entry => entry.guest?.kind || entry.domain), [web.domain('bob'), 'mentions', 'tag'])
    t.is(rows(db, 'SELECT count(*) AS n FROM blogs WHERE domain = ?', 'blogroll.example')[0].n, 0)
    t.deepEqual(from(db).sort(), [web.domain('bob'), web.domain('carol')].sort())
  } finally { await web.close() }
})
