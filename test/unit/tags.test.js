import { unit as test } from '../testpup.js'
import worker from '../../worker/index.js'
import { register, runQueue } from '../../worker/queue.js'
import { parseFeed } from '../../worker/feedParser.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'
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
    t.contains(html, '#indieweb #rss')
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

test('tags: an empty or junk tag in the list is a 404', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [] } })
  try {
    t.is((await get('/tags/rss,,ai.xml')).status, 404)
    t.is((await get('/tags/rss,no%20spaces.xml')).status, 404)
  } finally { await web.close() }
})

// every tag a post carries, each a way to wander off to that tag
test('tags: each post shows all its tags, on the page as links and in the feed as categories', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [{ slug: 'p', categories: ['rss', 'Gemini'] }] } })
  try {
    const html = await (await get('/tags/rss')).text()
    t.contains(html, '<a href="/tags/gemini">#gemini</a>')
    t.contains(html, '<a href="/tags/rss">#rss</a>')
    const xml = await (await get('/tags/rss.xml')).text()
    t.contains(xml, '<category>gemini</category>')
    t.contains(xml, '<category>rss</category>')
  } finally { await web.close() }
})
