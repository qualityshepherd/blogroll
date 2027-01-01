import { unit as test } from '../testpup.js'
import { checkDomain, CHECK_EVERY } from '../../worker/check.js'
import { FEED_EVERY } from '../../worker/queue.js'
import worker from '../../worker/index.js'
import { parseBlogroll } from '../../worker/blogroll.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const HOUR = 3600000
const full = '<p>' + 'word '.repeat(160) + '</p>'
const check = (db, web, name, opts = {}) => checkDomain(db, web.home(name), { now: NOW, budget: 45, ...opts })

test('check: no tag, so nothing to read and nobody registered', async t => {
  const web = await makeWeb({ alice: {} })
  const db = makeDb()
  try {
    const report = await check(db, web, 'alice')
    t.deepEqual({ ...report, checkedAt: 0 }, { domain: web.domain('alice'), home: web.home('alice'), link: null, error: null, roll: [], checkedAt: 0 })
    t.deepEqual(rows(db, 'SELECT * FROM blogs'), [])
  } finally { await web.close() }
})

test('check: homepage down says so', async t => {
  const web = await makeWeb({ alice: { status: { '/': 503 } } })
  try {
    t.is((await check(makeDb(), web, 'alice')).error, 'homepage: http 503')
  } finally { await web.close() }
})

test('check: tag found, every entry gets a status, in roll order', async t => {
  const web = await makeWeb({
    alice: { roll: ['good', 'broken', 'excerpts', 'quiet'] },
    good: { posts: [{ text: full }, { text: full }] },
    broken: { status: { '/feed.xml': 500 } },
    excerpts: { posts: [{ text: '<p>A teaser.</p>' }, { text: '<p>Another.</p>' }] },
    quiet: { posts: [] }
  })
  try {
    const report = await check(makeDb(), web, 'alice')
    t.is(report.link, `${web.home('alice')}blogroll.opml`)
    t.deepEqual(report.roll.map(blog => [blog.domain, blog.status, blog.error]), [
      [web.domain('good'), 'ok', null],
      [web.domain('broken'), 'error', 'http 500'],
      [web.domain('excerpts'), 'ok', null],
      [web.domain('quiet'), 'empty', null]
    ])
    // the http code behind each status, and where the blog itself lives
    t.deepEqual(report.roll.map(blog => [blog.code, blog.home]), [
      [200, web.home('good')],
      [500, web.home('broken')],
      [200, web.home('excerpts')],
      [200, web.home('quiet')]
    ])
  } finally { await web.close() }
})

test('check: a roll of homepages finds the feeds', async t => {
  const web = await makeWeb({ alice: { roll: ['good'], rollFormat: 'text' }, good: { posts: [{ text: full }] } })
  try {
    t.is((await check(makeDb(), web, 'alice')).roll[0].status, 'ok')
  } finally { await web.close() }
})

// the tag is what does it; the check never announces anything
test('check: tag found queues the blog quietly, due now', async t => {
  const web = await makeWeb({ alice: { roll: [] } })
  const db = makeDb()
  try {
    await check(db, web, 'alice')
    t.deepEqual(rows(db, 'SELECT domain, registered, roll_due FROM blogs').map(row => ({ ...row })),
      [{ domain: web.domain('alice'), registered: 1, roll_due: NOW }])
  } finally { await web.close() }
})

test('check: never more fetches than the budget, the rest say unchecked', async t => {
  const names = Array.from({ length: 10 }, (_, i) => `b${i}`)
  const blogs = { alice: { roll: names } }
  for (const name of names) blogs[name] = { posts: [{ text: full }] }
  const web = await makeWeb(blogs)
  try {
    const report = await check(makeDb(), web, 'alice', { budget: 6 })
    t.ok(web.hits.length <= 6)
    t.is(report.roll.filter(blog => blog.status === 'ok').length, 4)
    t.ok(report.roll.slice(4).every(blog => blog.status === 'unchecked'))
  } finally { await web.close() }
})

test('check: asking again within a few minutes gets the same answer, no fetches', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: { posts: [{ text: full }] } })
  const db = makeDb()
  try {
    const first = await check(db, web, 'alice')
    const hits = web.hits.length
    t.deepEqual(await check(db, web, 'alice', { now: NOW + CHECK_EVERY - 1 }), first)
    t.is(web.hits.length, hits)
    await check(db, web, 'alice', { now: NOW + CHECK_EVERY })
    t.ok(web.hits.length > hits)
  } finally { await web.close() }
})

test('check: only so many fresh checks a day, the plan says how many', async t => {
  const web = await makeWeb({ alice: {} })
  const db = makeDb()
  try {
    for (let i = 0; i < 3; i++) await check(db, web, 'alice', { now: NOW + i * CHECK_EVERY, checksPerDay: 3 })
    const hits = web.hits.length
    const report = await check(db, web, 'alice', { now: NOW + 3 * CHECK_EVERY, checksPerDay: 3 })
    t.is(report.error, 'too many checks today, try tomorrow')
    t.is(web.hits.length, hits)
  } finally { await web.close() }
})

// the route

// the page sends this; anything that pegs /check without it is turned away
const OVER = { 'x-toilet-paper': 'over' }
const ask = (query, env = { DB: makeDb() }, headers = OVER) => worker.fetch(new Request(`https://blogroll.example/check${query}`, { headers }), env)

test('GET /check: without the page\'s header it is a teapot, and nothing is fetched', async t => {
  const db = makeDb()
  for (const headers of [{}, { 'x-toilet-paper': 'under' }]) {
    const res = await ask('?domain=nobody.invalid', { DB: db }, headers)
    t.is(res.status, 418)
    t.is(await res.text(), 'the roll goes over')
  }
  t.deepEqual(rows(db, 'SELECT * FROM state'), [])
})

test('GET /check: json, and a domain however it is typed', async t => {
  const db = makeDb()
  const res = await ask('?domain=' + encodeURIComponent('https://WWW.Nobody.Invalid/some/post'), { DB: db })
  t.is(res.status, 200)
  t.match(res.headers.get('content-type'), /json/)
  const report = await res.json()
  t.is(report.domain, 'nobody.invalid')
  t.is(report.home, 'https://nobody.invalid/')
  t.ok(report.error)
})

test('GET /check: no domain or junk is a 400', async t => {
  for (const query of ['', '?domain=', '?domain=no%20way', '?domain=javascript%3Aalert(1)']) {
    t.is((await ask(query)).status, 400, query)
  }
})

test('check: an https guess at an http-only blog still works, and registers the http home', async t => {
  const web = await makeWeb({ alice: { roll: [] } })
  const db = makeDb()
  try {
    const report = await checkDomain(db, web.home('alice').replace('http:', 'https:'), { now: NOW })
    t.is(report.home, web.home('alice'))
    t.is(rows(db, 'SELECT home FROM blogs')[0].home, web.home('alice'))
  } finally { await web.close() }
})

// the cheap re-check: what the cron already read recently isn't fetched again

// what the cron stored: read from the roll entry's address unless said otherwise
const seed = (db, web, name, status, error, checked, code = 200, from = web.feed(name)) => db.sqlite.prepare(
  'INSERT INTO blogs (domain, home, feed_status, feed_error, feed_checked, feed_code, feed_from, added) VALUES (?, ?, ?, ?, ?, ?, ?, 0)'
).run(web.domain(name), web.home(name), status, error, checked, code, from)

// someone changed the line on their roll: what the cron read before was
// a different address, so it says nothing about this one
test('check: a recent cron read of a different address is fetched fresh', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: { posts: [{ text: full }] } })
  const db = makeDb()
  try {
    seed(db, web, 'bob', 'error', 'no feed found', NOW - HOUR, 200, web.home('bob'))
    const report = await check(db, web, 'alice')
    t.is(report.roll[0].status, 'ok')
    t.ok(web.hitsFor('bob').length > 0)
  } finally { await web.close() }
})

// the check page is the front door: a cron running behind mustn't empty its
// dots. what the cron last read at this address stands, status, error and
// code, however old. no fetch
test('check: what the cron last read at the same address is used as is, however old', async t => {
  const web = await makeWeb({ alice: { roll: ['bob', 'carol', 'dave'] }, bob: {}, carol: {}, dave: {} })
  const db = makeDb()
  try {
    seed(db, web, 'bob', 'ok', null, NOW - HOUR)
    seed(db, web, 'carol', 'error', 'http 500', NOW - 3 * FEED_EVERY, 500)
    seed(db, web, 'dave', 'error', 'fetch failed', NOW - HOUR, 0)
    const report = await check(db, web, 'alice')
    t.deepEqual(report.roll.map(blog => [blog.status, blog.error, blog.code]), [['ok', null, 200], ['error', 'http 500', 500], ['error', 'fetch failed', null]])
    t.deepEqual(['bob', 'carol', 'dave'].flatMap(name => web.hitsFor(name)), [])
  } finally { await web.close() }
})

test('check: a big roll the cron has read costs two fetches, nothing unchecked', async t => {
  const names = Array.from({ length: 42 }, (_, i) => `b${i}`)
  const blogs = { alice: { roll: names } }
  for (const name of names) blogs[name] = {}
  const web = await makeWeb(blogs)
  const db = makeDb()
  try {
    for (const name of names) seed(db, web, name, 'ok', null, NOW - HOUR)
    const report = await check(db, web, 'alice', { budget: 45 })
    t.is(web.hits.length, 2)
    t.ok(report.roll.every(blog => blog.status === 'ok'))
  } finally { await web.close() }
})

test('check: a missing feed shows its 404', async t => {
  const web = await makeWeb({ alice: { roll: ['gone'] } })
  try {
    const report = await check(makeDb(), web, 'alice')
    t.is(report.roll[0].status, 'error')
    t.is(report.roll[0].code, 404)
  } finally { await web.close() }
})

// a deploy can change what a check returns; a cached one from before is stale
test('check: a cached report in an older shape is checked fresh', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: { posts: [{ text: full }] } })
  const db = makeDb()
  try {
    const old = { at: NOW, report: { domain: web.domain('alice'), roll: [{ domain: web.domain('bob'), status: 'ok' }] } }
    db.sqlite.prepare('INSERT INTO state (key, value) VALUES (?, ?)').run(`check:${web.domain('alice')}`, JSON.stringify(old))
    const report = await check(db, web, 'alice')
    t.is(report.roll[0].code, 200)
    t.ok(web.hits.length > 0)
  } finally { await web.close() }
})

test('check: a feed whose address moved is its own status, with its code', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ text: full }], redirect: { '/old.xml': ['/feed.xml', 301] } } })
  try {
    web.blogs.alice.rollLink = `data:,${encodeURIComponent(`${web.home('bob')}old.xml`)}`
    const report = await check(makeDb(), web, 'alice')
    t.deepEqual([report.roll[0].status, report.roll[0].code], ['moved', 301])
  } finally { await web.close() }
})

test('check: says how many lines of a text roll were skipped', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ text: full }] } })
  try {
    web.blogs.alice.rollLink = `data:text/plain,${encodeURIComponent(`${web.home('bob')}\ncarol.example\n\ndave.example`)}`
    const report = await check(makeDb(), web, 'alice')
    t.deepEqual([report.roll.map(blog => blog.domain), report.skipped], [[web.domain('bob')], 2])
  } finally { await web.close() }
})

test('check: a blog that went quiet a year ago is dormant, with its last post', async t => {
  const date = new Date(NOW - 400 * 86400000)
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: { posts: [{ text: full, date: date.toUTCString() }] } })
  try {
    const report = await check(makeDb(), web, 'alice')
    t.is(report.roll[0].status, 'dormant')
    t.is(report.roll[0].lastPost.slice(0, 10), date.toISOString().slice(0, 10))
  } finally { await web.close() }
})

// the result page links the circle opml; it has to work right away, not
// after the cron's next run
test('check: the roll it just read is kept, so the circle opml works at once', async t => {
  const web = await makeWeb({ alice: { roll: ['bob', 'carol'] }, bob: {}, carol: {} })
  const db = makeDb()
  try {
    await check(db, web, 'alice')
    const res = await worker.fetch(new Request(`https://blogroll.example/circle/${web.domain('alice')}.opml`), { DB: db })
    t.is(res.status, 200)
    t.deepEqual(parseBlogroll(await res.text()).map(blog => blog.domain), [web.domain('bob'), web.domain('carol')])
    // and the cron still gets to it now, to bring the friends' rolls in
    t.is(rows(db, 'SELECT roll_due FROM blogs WHERE domain = ?', web.domain('alice'))[0].roll_due, NOW)
  } finally { await web.close() }
})

// past the cap, the check says how many were left out instead of dropping them quietly
test('check: says how many blogs past the first 42 were left out', async t => {
  const web = await makeWeb({ alice: {} })
  try {
    // 45 different blogs, plus a repeat of the first: repeats aren't extra blogs
    const lines = Array.from({ length: 45 }, (_, i) => `https://blog${i}.example/`)
    web.blogs.alice.rollLink = `data:text/plain,${encodeURIComponent([...lines, lines[0]].join('\n'))}`
    const report = await check(makeDb(), web, 'alice', { budget: 1 })
    t.deepEqual([report.roll.length, report.over], [42, 3])
  } finally { await web.close() }
})

test('check: says how many profiles were left out', async t => {
  const web = await makeWeb({ alice: {} })
  try {
    const lines = ['https://mastodon.social/@davew', 'https://bob.example/', 'https://bsky.app/profile/someone']
    web.blogs.alice.rollLink = `data:text/plain,${encodeURIComponent(lines.join('\n'))}`
    const report = await check(makeDb(), web, 'alice', { budget: 1 })
    t.deepEqual([report.roll.map(blog => blog.domain), report.profiles], [['bob.example'], 2])
  } finally { await web.close() }
})

// five at once against a cap of two: each has to see the others' counts
test('check: the daily cap holds when checks land at the same moment', async t => {
  const names = ['alice', 'bob', 'carol', 'dave', 'erin']
  const web = await makeWeb(Object.fromEntries(names.map(name => [name, {}])))
  const db = makeDb()
  try {
    const results = await Promise.all(names.map(name => check(db, web, name, { checksPerDay: 2 })))
    t.is(results.filter(result => result.error !== 'too many checks today, try tomorrow').length, 2)
  } finally { await web.close() }
})

// the check is a preview too: who you read and what they last wrote, from
// what the cron already has. nothing read yet has no post
test('check: each blog comes with its newest post the cron has', async t => {
  const web = await makeWeb({ alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ text: full }] }, carol: { posts: [{ text: full }] } })
  const db = makeDb()
  try {
    seed(db, web, 'bob', 'ok', null, NOW - HOUR)
    const post = { title: 'Fences', url: `${web.home('bob')}posts/fences`, date: '2026-12-09T08:00:00.000Z' }
    db.sqlite.prepare('UPDATE blogs SET post_title = ?, post_url = ?, post_date = ? WHERE domain = ?').run(post.title, post.url, post.date, web.domain('bob'))
    const report = await check(db, web, 'alice')
    t.deepEqual(report.roll.map(blog => blog.post), [post, null])
  } finally { await web.close() }
})

// the live roll's picture: the feed's own image, or a color for its letter,
// the same color the live roll gives it
// a blog with its own tag widens your circle: its roll is your hop 1
test('check: each blog says whether it has a roll of its own', async t => {
  const web = await makeWeb({ alice: { roll: ['bob', 'carol'] }, bob: { roll: ['dave'] }, carol: { posts: [{ text: full }] }, dave: {} })
  const db = makeDb()
  try {
    await check(db, web, 'bob')
    const report = await check(db, web, 'alice')
    t.deepEqual(report.roll.map(blog => blog.hasRoll), [true, false])
  } finally { await web.close() }
})

test('check: a blog in a folder links where its feed said it lives', async t => {
  const web = await makeWeb({ alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ text: full }] }, carol: { posts: [{ text: full }] } })
  const db = makeDb()
  try {
    seed(db, web, 'bob', 'ok', null, NOW - HOUR)
    db.sqlite.prepare('UPDATE blogs SET feed_home = ? WHERE domain = ?').run(`${web.home('bob')}blog/`, web.domain('bob'))
    const report = await check(db, web, 'alice')
    t.deepEqual(report.roll.map(blog => blog.home), [`${web.home('bob')}blog/`, web.home('carol')])
  } finally { await web.close() }
})

test('check: each blog comes with its picture and its color', async t => {
  const web = await makeWeb({ alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ text: full }] }, carol: { posts: [{ text: full }] } })
  const db = makeDb()
  try {
    seed(db, web, 'bob', 'ok', null, NOW - HOUR)
    const image = `${web.home('bob')}avatar.png`
    db.sqlite.prepare('UPDATE blogs SET feed_image = ? WHERE domain = ?').run(image, web.domain('bob'))
    const report = await check(db, web, 'alice')
    t.deepEqual(report.roll.map(blog => blog.image), [image, null])
    const [bob, carol] = report.roll.map(blog => blog.color)
    t.ok(/^#[0-9a-f]{6}$/i.test(bob) && /^#[0-9a-f]{6}$/i.test(carol))
    t.not(bob, carol)
  } finally { await web.close() }
})

// guests come from our own tables: never fetched, always readable, and the
// same line the live roll will show
test('check: guests on the roll are never fetched, and say what they are', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ text: full, categories: ['rss'] }] } })
  const db = makeDb()
  try {
    const lines = [web.home('bob'), 'https://blogroll.example/mentions/' + web.domain('alice') + '.xml', 'https://blogroll.example/tags/rss.xml']
    web.blogs.alice.rollLink = `data:,${encodeURIComponent(lines.join('\n'))}`
    const report = await check(db, web, 'alice', { domain: 'blogroll.example', site: 'https://blogroll.example' })
    const [blog, mentions, rss] = report.roll
    t.is(blog.guest, undefined)
    t.deepEqual([mentions.guest, mentions.mentions, mentions.status, mentions.home], ['mentions', true, 'ok', `https://blogroll.example/mentions/${web.domain('alice')}`])
    t.deepEqual([rss.guest, rss.tag, rss.title, rss.status, rss.home], ['tag', 'rss', '#rss', 'ok', 'https://blogroll.example/tags/rss'])
    t.is(new Set(report.roll.map(entry => entry.color)).size, 3)
  } finally { await web.close() }
})

// a pub is read right there, like any feed: its top story is what the live
// roll will show
test('check: a pub on the roll shows its top story', async t => {
  const web = await makeWeb({
    alice: {},
    news: { posts: [{ slug: 'top', title: 'Top story', date: 'Wed, 09 Dec 2026 08:00:00 GMT' }, { slug: 'new', title: 'Newest', date: 'Thu, 10 Dec 2026 11:00:00 GMT' }] }
  })
  const db = makeDb()
  try {
    web.blogs.alice.rollLink = `data:,${encodeURIComponent(`${web.feed('news')}#pub`)}`
    const [pub] = (await check(db, web, 'alice', { domain: 'blogroll.example', site: 'https://blogroll.example' })).roll
    t.deepEqual([pub.guest, pub.status, pub.title, pub.home], ['pub', 'ok', 'news', `https://blogroll.example/pubs/${encodeURIComponent(web.feed('news'))}`])
    t.deepEqual([pub.post.title, pub.post.url], ['Top story', web.post('news', 'top')])
  } finally { await web.close() }
})

// notes are read right there too: the newest post's first line is the headline
test('check: notes on the roll show the first line of the newest post', async t => {
  const web = await makeWeb({ alice: {}, wight: { posts: [{ slug: 'a', title: '', text: '<p>Played a game tonight.</p><p>More later.</p>' }] } })
  const db = makeDb()
  try {
    web.blogs.alice.rollLink = `data:,${encodeURIComponent(`${web.feed('wight')}#notes`)}`
    const [notes] = (await check(db, web, 'alice', { domain: 'blogroll.example', site: 'https://blogroll.example' })).roll
    t.deepEqual([notes.guest, notes.status, notes.home], ['notes', 'ok', `https://blogroll.example/notes/${encodeURIComponent(web.feed('wight'))}`])
    t.deepEqual([notes.post.title, notes.post.url], ['Played a game tonight.', web.post('wight', 'a')])
  } finally { await web.close() }
})
