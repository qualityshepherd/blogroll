import { unit as test } from '../testpup.js'
import worker from '../../worker/index.js'
import { register, runQueue } from '../../worker/queue.js'
import { tagRows, saveTags } from '../../worker/tags.js'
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

test('tags: an empty or junk tag in the list is a 404', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob'] }, bob: { posts: [] } })
  try {
    t.is((await get('/tags/rss,,ai.xml')).status, 404)
    t.is((await get('/tags/rss,no%20spaces.xml')).status, 404)
  } finally { await web.close() }
})

// every tag a post carries, each a way to wander off to that tag
test('tags: each post shows its shared tags, on the page as links and in the feed as categories', async t => {
  const { web, get } = await setup({ alice: { roll: ['bob', 'carol'] }, bob: { posts: [{ slug: 'p', categories: ['rss', 'Gemini'] }] }, carol: { posts: [{ slug: 'g', categories: ['gemini'] }] } })
  try {
    const html = await (await get('/tags/rss')).text()
    t.contains(html, '<a href="/tags/gemini">#gemini</a>')
    t.contains(html, '<a href="/tags/rss">#rss</a>')
    const xml = await (await get('/tags/rss.xml')).text()
    t.contains(xml, '<category>gemini</category>')
    t.contains(xml, '<category>rss</category>')
  } finally { await web.close() }
})

// in a reader: whose post it is in the list, a reason to open the item, and
// a picture in the sidebar. still no post text: the post is theirs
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
  } finally { await web.close() }
})

test('tags: the feed\'s picture is there to load', async t => {
  const res = await worker.fetch(new Request('https://blogroll.example/tag.png'), { ASSETS: assetsBinding() })
  t.is(res.status, 200)
  t.match(res.headers.get('content-type'), /png|octet/)
})

// a row looks like the roll: the blog's own picture, else its letter in its color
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

// rows kept before positions existed are all 0: the next read of the feed puts
// them in the writer's order, no backfill needed
test('tags: rows from before positions get the writer\'s order on the next read', async t => {
  const db = makeDb()
  for (const tag of ['ai', 'indieweb', 'rss']) {
    db.sqlite.prepare("INSERT INTO tags (tag, domain, post, title, date) VALUES (?, 'a.example', 'https://a.example/p', 'P', '2026-12-01T00:00:00Z')").run(tag)
  }
  await saveTags(db, tagRows('a.example', [{ url: 'https://a.example/p', title: 'P', date: '2026-12-01T00:00:00Z', tags: ['rss', 'ai', 'indieweb'] }], 'https://a.example/feed', NOW))
  t.deepEqual(rows(db, 'SELECT tag FROM tags ORDER BY pos').map(row => row.tag), ['rss', 'ai', 'indieweb'])
})
