import { unit as test } from '../testpup.js'
import worker from '../../worker/index.js'
import { register, runQueue } from '../../worker/queue.js'
import { tagRows, saveTags, ROLLS } from '../../worker/tags.js'
import { parseFeed } from '../../worker/feedParser.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'
import { readFileSync } from 'node:fs'
import { assetsBinding } from '../helpers/app.js'

// before the rolls that start the tag graph were frozen, and after
const NOW = Date.parse('2026-12-10T12:00:00Z')
const LATER = Date.parse('2027-01-10T12:00:00Z')

const drain = async (db, now = NOW) => {
  for (let i = 0; i < 100; i++) if ((await runQueue(db, { now, budget: 1000, queries: 1000 })).idle) return
}

const setup = async blogs => {
  const web = await makeWeb(blogs)
  const db = makeDb()
  await register(db, web.home('alice'), NOW)
  await drain(db)
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
  const get = path => worker.fetch(new Request(`https://blogroll.example${path}`), env)
  return { web, db, env, get }
}

const urlsOf = async res => parseFeed(await res.text()).map(post => post.url)

test('tags: a post\'s categories and #hashtags each land in that tag\'s feed', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob'] },
    bob: { posts: [{ slug: 'feeds', categories: ['RSS'], text: '<p>Words. #IndieWeb</p>' }, { slug: 'cats' }] }
  })
  try {
    const res = await get('/tags/rss.xml')
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /rss\+xml/)
    t.deepEqual(await urlsOf(res), [web.post('bob', 'feeds')])
    t.deepEqual(await urlsOf(await get('/tags/indieweb.xml')), [web.post('bob', 'feeds')])
  } finally { await web.close() }
})

test('tags: the feed is the newest 42, newest first', async t => {
  const posts = count => Array.from({ length: count }, (unused, i) => ({ slug: `p${i}`, categories: ['rss'] }))
  const { web, get } = await setup({ alice: { roll: ['bob', 'carol', 'dave'] }, bob: { posts: posts(20) }, carol: { posts: posts(20) }, dave: { posts: posts(3) } })
  try {
    const urls = await urlsOf(await get('/tags/rss.xml'))
    t.is(urls.length, 42)
    t.ok([web.post('bob', 'p0'), web.post('carol', 'p0'), web.post('dave', 'p0')].includes(urls[0]))
  } finally { await web.close() }
})

test('tags: the page lists the same posts, and its links pass search engines nothing', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [{ slug: 'feeds', title: 'On <feeds>', categories: ['rss'] }] } })
  try {
    const res = await get('/tags/rss')
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /text\/html/)
    const html = await res.text()
    t.contains(html, `href="${web.post('bob', 'feeds')}" rel="nofollow ugc"`)
    t.contains(html, 'On &lt;feeds&gt;')
    t.contains(html, 'href="/tags/rss.xml"')
  } finally { await web.close() }
})

test('tags: a tag nobody uses yet is an empty feed, not an error', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [] } })
  try {
    const res = await get('/tags/ttrpg.xml')
    t.is(res.status, 200)
    t.deepEqual(await urlsOf(res), [])
  } finally { await web.close() }
})

test('tags: junk is a 404', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [] } })
  try {
    t.is((await get('/tags/no%20spaces.xml')).status, 404)
    t.is((await get(`/tags/${'x'.repeat(65)}.xml`)).status, 404)
    t.is((await get('/tags/rss,,ai.xml')).status, 404)
    t.is((await get('/tags/rss,no%20spaces.xml')).status, 404)
  } finally { await web.close() }
})

// a ring of new rolls that only list each other reaches nobody. one real
// roll listing one of them brings it in; dropping it lets it go again
test('tags: only blogs connected to the rolls that started it count', async t => {
  const { web, db, get } = await setup({
    alice: { roll: ['bob'] },
    bob: { posts: [{ slug: 'real', categories: ['rss'] }] },
    spam: { roll: ['spammer'], posts: [{ slug: 'buy', categories: ['rss'] }] },
    spammer: { roll: ['spam'], posts: [{ slug: 'now', categories: ['rss'] }] }
  })
  try {
    await register(db, web.home('spam'), LATER)
    await drain(db, LATER)
    t.deepEqual(await urlsOf(await get('/tags/rss.xml')), [web.post('bob', 'real')])
    web.blogs.alice.roll = ['bob', 'spam']
    await drain(db, LATER + 2 * 86400000)
    t.deepEqual((await urlsOf(await get('/tags/rss.xml'))).sort(), [web.post('bob', 'real'), web.post('spam', 'buy'), web.post('spammer', 'now')].sort())
  } finally { await web.close() }
})

test('tags: a denied blog\'s posts vanish from tag feeds on the next read, rows stay', async t => {
  const { web, db, env, get } = await setup({
    alice: { roll: ['bob', 'carol'] },
    bob: { posts: [{ slug: 'ok', categories: ['rss'] }] },
    carol: { posts: [{ slug: 'awful', categories: ['rss'] }] }
  })
  try {
    t.is((await urlsOf(await get('/tags/rss.xml'))).length, 2)
    env.ASSETS = assetsBinding({ '/denied.txt': web.domain('carol') })
    t.deepEqual(await urlsOf(await get('/tags/rss.xml')), [web.post('bob', 'ok')])
    t.is(rows(db, 'SELECT count(*) AS n FROM tags WHERE domain = ?', web.domain('carol'))[0].n, 1)
  } finally { await web.close() }
})

test('tags: a post a feed claims on someone else\'s site isn\'t tagged as theirs', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob'] },
    bob: { posts: [{ url: 'http://elsewhere.localhost/post', categories: ['rss'] }] }
  })
  try {
    t.deepEqual(await urlsOf(await get('/tags/rss.xml')), [])
  } finally { await web.close() }
})

// commas: several tags in one feed, a post once however many it matches
test('tags: commas follow several tags at once, each post once', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob', 'carol', 'dave'] },
    bob: { posts: [{ slug: 'both', categories: ['rss', 'IndieWeb'] }] },
    carol: { posts: [{ slug: 'one', categories: ['indieweb'] }] },
    dave: { posts: [{ slug: 'other', categories: ['ai'] }] }
  })
  try {
    const urls = await urlsOf(await get('/tags/indieweb,rss.xml'))
    t.deepEqual(urls.sort(), [web.post('bob', 'both'), web.post('carol', 'one')].sort())
    const html = await (await get('/tags/indieweb,rss')).text()
    // each tag in the heading goes to its own page
    t.contains(html, '<h2><a href="/tags/indieweb">#indieweb</a> <a href="/tags/rss">#rss</a></h2>')
  } finally { await web.close() }
})

test('tags: the same tags in any order, case or repeat are one address', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [] } })
  try {
    const res = await get('/tags/RSS,indieweb,rss.xml')
    t.is(res.status, 301)
    t.is(res.headers.get('location'), '/tags/indieweb,rss.xml')
    t.is((await get('/tags/rss,indieweb')).headers.get('location'), '/tags/indieweb,rss')
    t.is((await get('/tags/indieweb,rss.xml')).status, 200)
  } finally { await web.close() }
})

test('tags: in a reader, each item credits its blog and links its tags; the feed has a picture', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ slug: 'p', categories: ['rss', 'gemini'] }] }, carol: { posts: [{ slug: 'g', categories: ['gemini'] }] } })
  try {
    const xml = await (await get('/tags/rss.xml')).text()
    t.contains(xml, 'xmlns:dc="http://purl.org/dc/elements/1.1/"')
    t.contains(xml, `<dc:creator>${web.domain('bob')}</dc:creator>`)
    const body = parseFeed(xml)[0].content
    t.contains(body, `Read it on <a href="${web.post('bob', 'p')}">${web.domain('bob')}</a>`)
    t.contains(body, '<a href="https://blogroll.example/tags/gemini">#gemini</a>')
    t.contains(xml, '<image><url>https://blogroll.example/tag.png</url><title>#rss</title><link>https://blogroll.example/tags/rss</link></image>')
    t.is((await worker.fetch(new Request('https://blogroll.example/tag.png'), { ASSETS: assetsBinding() })).status, 200)
  } finally { await web.close() }
})

test('tags: each post on the page wears its blog\'s picture, or its letter', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob', 'carol'] },
    bob: { image: 'https://bob.example/me.png', posts: [{ slug: 'b', categories: ['rss'] }] },
    carol: { posts: [{ slug: 'c', categories: ['rss'] }] }
  })
  try {
    const html = await (await get('/tags/rss')).text()
    t.contains(html, '<img class="post-pic" src="https://bob.example/me.png" alt="" width="48" height="48" loading="lazy" referrerpolicy="no-referrer">')
    t.match(html, /<svg class="post-pic"[^>]*>.*>C<\/text><\/svg>/)
  } finally { await web.close() }
})

// a tag only one blog uses leads nowhere but back to that blog: not shown.
// the page's own tags always are. stored either way, so it heals itself
test('tags: a post shows only tags another blog shares, plus the ones you\'re looking at', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob', 'carol'] },
    bob: { posts: [{ slug: 'b', categories: ['rss', 'indieweb', 'bobsthing'] }] },
    carol: { posts: [{ slug: 'c', categories: ['indieweb', 'gemini'] }] }
  })
  try {
    const html = await (await get('/tags/rss')).text()
    t.contains(html, '<a href="/tags/indieweb">#indieweb</a>')
    t.contains(html, '<a href="/tags/rss">#rss</a>')
    t.falsy(html.includes('#bobsthing'))
    const xml = await (await get('/tags/rss.xml')).text()
    t.contains(xml, '<category>indieweb</category>')
    t.falsy(xml.includes('bobsthing'))
    t.contains(await (await get('/tags/bobsthing')).text(), '<a href="/tags/bobsthing">#bobsthing</a>')
  } finally { await web.close() }
})

// a post's tags in the order its writer gave them: that's signal. truncated
// on the page, so the first ones are the ones that show
test('tags: a post\'s tags keep the writer\'s order', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob', 'carol'] },
    bob: { posts: [{ slug: 'b', categories: ['smallweb', 'ai', 'indieweb'] }] },
    carol: { posts: [{ slug: 'c', categories: ['ai', 'indieweb', 'smallweb'] }] }
  })
  try {
    const html = await (await get('/tags/ai')).text()
    const row = html.slice(html.indexOf(web.post('bob', 'b')))
    t.match(row, /#smallweb<\/a> <a[^>]*>#ai<\/a> <a[^>]*>#indieweb/)
  } finally { await web.close() }
})

// d1 bills rows written: reading the same feed again writes nothing, and a
// writer reordering their tags writes only what moved
test('tags: reading the same posts again writes no rows; a reorder writes only what moved', async t => {
  const db = makeDb()
  const posts = [{ url: 'https://a.example/p', title: 'P', date: '2026-12-01T00:00:00Z', tags: ['rss', 'ai', 'indieweb'] }]
  await saveTags(db, tagRows('a.example', posts, 'https://a.example/feed', NOW))
  const before = db.changes
  await saveTags(db, tagRows('a.example', posts, 'https://a.example/feed', NOW))
  t.is(db.changes, before)
  await saveTags(db, tagRows('a.example', [{ ...posts[0], tags: ['ai', 'rss', 'indieweb'] }], 'https://a.example/feed', NOW))
  t.is(db.changes - before, 2)
})

test('tags: a tag the post no longer carries is dropped on the next read', async t => {
  const db = makeDb()
  const post = tags => [{ url: 'https://a.example/p', title: 'P', date: '2026-12-01T00:00:00Z', tags }]
  await saveTags(db, tagRows('a.example', post(['rss', 'ai', 'spam']), 'https://a.example/feed', NOW))
  await saveTags(db, tagRows('a.example', post(['rss', 'ai']), 'https://a.example/feed', NOW))
  t.deepEqual(rows(db, 'SELECT tag FROM tags ORDER BY pos').map(row => row.tag), ['rss', 'ai'])
  const before = db.changes
  await saveTags(db, tagRows('a.example', post(['rss', 'ai']), 'https://a.example/feed', NOW))
  t.is(db.changes, before)
})

// shared on mastodon and the like: a card that says what the page is
test('tags: the page carries a card for when it is shared', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [] } })
  try {
    const html = await (await get('/tags/indieweb,rss')).text()
    t.contains(html, '<meta property="og:title" content="#indieweb #rss">')
    t.contains(html, '<meta property="og:description" content="The newest posts tagged #indieweb #rss, from blogs on blogrolls">')
    t.contains(html, '<meta property="og:image" content="https://blogroll.example/tag-card.png">')
    t.contains(html, '<meta property="og:url" content="https://blogroll.example/tags/indieweb,rss">')
  } finally { await web.close() }
})

// every uncached tag page walks the rolls. without an index it reads all
// 666 blogs to find the 31 with a roll; a crawler walking every tag pays it each time
test('tags: finding the rolls reads only blogs with one', t => {
  const plan = makeDb().sqlite.prepare(`EXPLAIN QUERY PLAN ${ROLLS}`).all().map(row => row.detail).join('\n')
  t.assert.match(plan, /USING INDEX blogs_with_rolls/)
})

// polite crawlers (GPTBot, Baidu) walked every tag. the homepage stays findable
test('tags: crawlers are asked to stay off tag pages, not the homepage', t => {
  const robots = readFileSync('assets/robots.txt', 'utf8')
  t.assert.match(robots, /^User-agent: \*$/m)
  t.assert.match(robots, /^Disallow: \/tags\/$/m)
  t.assert.doesNotMatch(robots, /^Disallow: \/$/m)
})

// every feed read clears each post's dropped tags. without an index by post,
// each clear reads the whole table: 23k rows, 200k times a day, a $19 bill
test('saveTags: clearing a post\'s tags looks it up, never reads every tag', async t => {
  const db = makeDb()
  const sent = []
  const prepare = db.prepare
  db.prepare = sql => { sent.push(sql); return prepare(sql) }
  await saveTags(db, [
    { domain: 'a.example', post: 'https://a.example/1', title: 'one', date: '2026-12-30', tags: ['rss'] },
    { domain: 'a.example', post: 'https://a.example/2', title: 'two', date: '2026-12-30', tags: [] }
  ])
  const clears = sent.filter(sql => sql.startsWith('DELETE FROM tags'))
  t.is(clears.length, 2)
  for (const sql of clears) {
    const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...sql.match(/\?/g).map(() => 'x')).map(step => step.detail)
    t.falsy(plan.some(step => /^SCAN tags\b/.test(step)), `${sql}: ${plan.join('; ')}`)
  }
})
