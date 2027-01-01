import { unit as test } from '../testpup.js'
import worker from '../../worker/index.js'
import { register, runQueue, ROLL_EVERY } from '../../worker/queue.js'
import { LAZY_PER_DAY } from '../../worker/read.js'
import { parseFeed } from '../../worker/feedParser.js'
import { feedImage } from '../../worker/feeds.js'
import { parseBlogroll } from '../../worker/blogroll.js'
import { authorOf } from '../../worker/marked.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'
import { assetsBinding } from '../helpers/app.js'
import { makeCache, withCache } from '../helpers/cache.js'

const NOW = Date.parse('2026-12-10T12:00:00Z')

const drain = async (db, now = NOW) => {
  for (let i = 0; i < 100; i++) if ((await runQueue(db, { now, budget: 1000, queries: 1000 })).idle) return
}

const pals = () => ({
  alice: { roll: ['bob'] },
  bob: { roll: ['carol'], posts: [{ slug: 'hi-alice', title: 'Hi Alice', links: [{ to: 'alice', path: '/posts/1' }] }] },
  carol: { posts: [{ slug: 'me-too', title: 'Me too', links: [{ to: 'alice', path: '/posts/1/' }, 'alice'] }] }
})

const setup = async (blogs = pals()) => {
  const web = await makeWeb(blogs)
  const db = makeDb()
  await register(db, web.home('alice'), NOW)
  await drain(db)
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
  const get = (path, ctx) => worker.fetch(new Request(`https://blogroll.example${path}`), env, ctx)
  return { web, db, get }
}

const feedOf = async res => parseFeed(await res.text(), { url: 'https://blogroll.example/' })

// the mention feed

test('feed: an owner\'s mentions, newest first, as rss', async t => {
  const { web, get } = await setup()
  try {
    const res = await get(`/mentions/${web.domain('alice')}.xml`)
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /rss\+xml/)
    const items = await feedOf(res)
    t.deepEqual(items.map(i => i.url).sort(), [web.post('bob', 'hi-alice'), web.post('carol', 'me-too'), web.post('carol', 'me-too')].sort())
  } finally { await web.close() }
})

// what feed validators look for: the feed's own address, and when it last changed
test('feed: says where it lives and when its newest mention landed', async t => {
  const { web, get } = await setup()
  try {
    const xml = await (await get(`/mentions/${web.domain('alice')}.xml`)).text()
    t.contains(xml, `<atom:link href="https://blogroll.example/mentions/${web.domain('alice')}.xml" rel="self" type="application/rss+xml"/>`)
    const built = /<lastBuildDate>([^<]+)<\/lastBuildDate>/.exec(xml)?.[1]
    const newest = [...xml.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)].map(match => Date.parse(match[1])).sort((a, b) => b - a)[0]
    t.is(Date.parse(built), newest)
  } finally { await web.close() }
})

test('feed: each item says who, what they linked, and who brought them in', async t => {
  const { web, get } = await setup()
  try {
    const items = await feedOf(await get(`/mentions/${web.domain('alice')}.xml`))
    const bob = items.find(i => i.url === web.post('bob', 'hi-alice'))
    t.is(bob.title, 'Hi Alice')
    t.contains(bob.content, web.domain('bob'))
    t.contains(bob.content, `${web.home('alice')}posts/1`)
    const carol = items.find(i => i.url === web.post('carol', 'me-too'))
    t.contains(carol.content, `via ${web.domain('bob')}`)
  } finally { await web.close() }
})

// a mentions feed on a roll shows up as whoever linked you last: their face
test('feed: its picture is the newest mentioner\'s', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob'] },
    bob: { roll: ['carol'], image: 'https://img.example/bob.png', posts: [{ slug: 'old', title: 'Old', date: 'Mon, 01 Dec 2026 10:00:00 GMT', links: ['alice'] }] },
    carol: { image: 'https://img.example/carol.png', posts: [{ slug: 'new', title: 'New', date: 'Tue, 09 Dec 2026 10:00:00 GMT', links: ['alice'] }] }
  })
  try {
    const xml = await (await get(`/mentions/${web.domain('alice')}.xml`)).text()
    t.is(feedImage(xml, 'https://blogroll.example/'), 'https://img.example/carol.png')
  } finally { await web.close() }
})

test('feed: no picture when the newest mentioner has none', async t => {
  const { web, get } = await setup()
  try {
    const xml = await (await get(`/mentions/${web.domain('alice')}.xml`)).text()
    t.is(feedImage(xml, 'https://blogroll.example/'), null)
  } finally { await web.close() }
})

test('feed: drop a friend and their mentions vanish; add them back and they return', async t => {
  const { web, db, get } = await setup()
  const urls = async () => (await feedOf(await get(`/mentions/${web.domain('alice')}.xml`))).map(i => i.url)
  try {
    web.blogs.alice.roll = []
    await drain(db, NOW + ROLL_EVERY)
    t.deepEqual(await urls(), [])
    t.is(rows(db, 'SELECT count(*) AS n FROM mentions')[0].n, 3)
    web.blogs.alice.roll = ['bob']
    await drain(db, NOW + 2 * ROLL_EVERY)
    t.is((await urls()).length, 3)
  } finally { await web.close() }
})

test('feed: a friend of a friend leaves when the friend drops them', async t => {
  const { web, db, get } = await setup()
  try {
    web.blogs.bob.roll = []
    await drain(db, NOW + ROLL_EVERY)
    const items = await feedOf(await get(`/mentions/${web.domain('alice')}.xml`))
    t.deepEqual(items.map(i => i.url), [web.post('bob', 'hi-alice')])
  } finally { await web.close() }
})

test('feed: not on blogroll gets one item saying how, and a check is queued', async t => {
  const db = makeDb()
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
  const res = await worker.fetch(new Request('https://blogroll.example/mentions/new.blog.xml'), env)
  t.is(res.status, 200)
  const [item] = parseFeed(await res.text(), { url: 'https://blogroll.example/' })
  t.contains(item.content, 'rel="blogroll"')
  t.contains(item.content, 'https://blogroll.example')
  t.deepEqual(rows(db, 'SELECT domain, home, registered FROM blogs').map(row => ({ ...row })),
    [{ domain: 'new.blog', home: 'https://new.blog/', registered: 1 }])
})

test('feed: an owner with no tag is let go by the queue, and not re-queued for a day', async t => {
  const web = await makeWeb({ nobody: {} })
  const db = makeDb()
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
  const get = () => worker.fetch(new Request(`https://blogroll.example/mentions/${web.domain('nobody')}.xml`), env)
  try {
    await get()
    // the fake web is http; a stranger's home is guessed as https
    db.sqlite.prepare('UPDATE blogs SET home = ?').run(web.home('nobody'))
    // the handler uses the real clock, so the queue does too here
    await drain(db, Date.now())
    t.is(rows(db, 'SELECT registered FROM blogs')[0].registered, 0)
    await get()
    t.is(rows(db, 'SELECT registered FROM blogs')[0].registered, 0)
  } finally { await web.close() }
})

test('feed: strangers can only queue so many checks a day', async t => {
  const db = makeDb()
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
  for (let i = 0; i <= LAZY_PER_DAY; i++) {
    await worker.fetch(new Request(`https://blogroll.example/mentions/blog${i}.example.xml`), env)
  }
  t.is(rows(db, 'SELECT count(*) AS n FROM blogs')[0].n, LAZY_PER_DAY)
})

test('feed: the strangers cap holds when they all arrive at once', async t => {
  const db = makeDb()
  const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
  await Promise.all(Array.from({ length: LAZY_PER_DAY + 5 }, (_, i) =>
    worker.fetch(new Request(`https://blogroll.example/mentions/rush${i}.example.xml`), env)))
  t.is(rows(db, 'SELECT count(*) AS n FROM blogs')[0].n, LAZY_PER_DAY)
})

// the same mentions as a page a person can read, at the feed's address minus .xml

test('page: an owner\'s mentions, readable in a browser', async t => {
  const { web, get } = await setup()
  try {
    const res = await get(`/mentions/${web.domain('alice')}`)
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /text\/html/)
    const html = await res.text()
    t.contains(html, `href="${web.post('bob', 'hi-alice')}"`)
    t.contains(html, `via ${web.domain('bob')}`)
    t.contains(html, `>https://blogroll.example/mentions/${web.domain('alice')}.xml</a>`)
  } finally { await web.close() }
})

test('page: carries a card for when it is shared', async t => {
  const { web, get } = await setup()
  try {
    const html = await (await get(`/mentions/${web.domain('alice')}`)).text()
    t.contains(html, `<meta property="og:title" content="Mentions of ${web.domain('alice')}">`)
    t.contains(html, '<meta property="og:image" content="https://blogroll.example/og.png">')
  } finally { await web.close() }
})

test('page: a post title can\'t put html on the page', async t => {
  const { web, get } = await setup({
    alice: { roll: ['bob'] },
    bob: { posts: [{ slug: 'sneaky', title: '<img src=x onerror=alert(1)>', links: [{ to: 'alice', path: '/' }] }] }
  })
  try {
    const html = await (await get(`/mentions/${web.domain('alice')}`)).text()
    t.is(html.includes('<img src=x'), false)
  } finally { await web.close() }
})

test('page: not on blogroll says how', async t => {
  const res = await worker.fetch(new Request('https://blogroll.example/mentions/new.blog'), { DB: makeDb(), DOMAIN_NAME: 'blogroll.example' })
  t.is(res.status, 200)
  t.contains(await res.text(), 'href="/?domain=new.blog"')
})

test('feed: a bad domain is a 404', async t => {
  const env = { DB: makeDb() }
  for (const path of ['/mentions/.xml', '/mentions/no%20way.xml', '/mentions/a..b.xml', '/mentions/x.xml?']) {
    const res = await worker.fetch(new Request(`https://blogroll.example${path}`), env)
    t.is(res.status, 404, path)
  }
})

test('feed: cached at the edge for a while, readable from anywhere', async t => {
  const { web, get } = await setup()
  try {
    const res = await get(`/mentions/${web.domain('alice')}.xml`)
    t.match(res.headers.get('cache-control'), /max-age=\d+/)
    t.is(res.headers.get('access-control-allow-origin'), '*')
  } finally { await web.close() }
})

// the embed's json: one page's mentions

test('for: one page\'s mentions, matched however the url is spelled', async t => {
  const { web, get } = await setup()
  try {
    const page = encodeURIComponent(`${web.home('alice').replace('http:', 'https:')}posts/1/?utm_source=x#top`)
    const res = await get(`/mentions/for?url=${page}`)
    t.is(res.status, 200)
    t.is(res.headers.get('access-control-allow-origin'), '*')
    const body = await res.json()
    t.deepEqual(body.map(mention => mention.from_post).sort(), [web.post('bob', 'hi-alice'), web.post('carol', 'me-too')].sort())
    t.deepEqual(Object.keys(body[0]).sort(), ['from_date', 'from_domain', 'from_post', 'from_title', 'via'])
  } finally { await web.close() }
})

test('for: only that page, only the current circle', async t => {
  const { web, db, get } = await setup()
  try {
    const home = await (await get(`/mentions/for?url=${encodeURIComponent(web.home('alice'))}`)).json()
    t.deepEqual(home.map(mention => mention.from_post), [web.post('carol', 'me-too')])
    web.blogs.bob.roll = []
    await drain(db, NOW + ROLL_EVERY)
    t.deepEqual(await (await get(`/mentions/for?url=${encodeURIComponent(web.home('alice'))}`)).json(), [])
  } finally { await web.close() }
})

test('for: a page on a blog we do not know is an empty list, and queues a check', async t => {
  const db = makeDb()
  const res = await worker.fetch(new Request('https://blogroll.example/mentions/for?url=https%3A%2F%2Fnew.blog%2Fpost'), { DB: db })
  t.deepEqual(await res.json(), [])
  t.is(rows(db, 'SELECT domain FROM blogs')[0].domain, 'new.blog')
})

test('for: no url or a junk one is a 400', async t => {
  const env = { DB: makeDb() }
  for (const query of ['', '?url=', '?url=nope', '?url=javascript%3Aalert(1)']) {
    t.is((await worker.fetch(new Request(`https://blogroll.example/mentions/for${query}`), env)).status, 400, query)
  }
})

test('fetch: anything else is a 404', async t => {
  t.is((await worker.fetch(new Request('https://blogroll.example/nope'), { DB: makeDb() })).status, 404)
})

// the operator's kill switch: assets/denied.txt

const deniedEnv = (db, list) => ({ DB: db, DOMAIN_NAME: 'blogroll.example', ASSETS: assetsBinding({ '/denied.txt': list }) })

test('denied: their mentions vanish from feeds and embeds on the next read, rows stay', async t => {
  const { web, db } = await setup()
  try {
    const env = deniedEnv(db, `${web.domain('carol')}  # test`)
    const feed = parseFeed(await (await worker.fetch(new Request(`https://blogroll.example/mentions/${web.domain('alice')}.xml`), env)).text(), { url: 'x' })
    t.deepEqual(feed.map(i => i.url), [web.post('bob', 'hi-alice')])
    const page = encodeURIComponent(`${web.home('alice')}posts/1`)
    const json = await (await worker.fetch(new Request(`https://blogroll.example/mentions/for?url=${page}`), env)).json()
    t.deepEqual(json.map(mention => mention.from_domain), [web.domain('bob')])
    t.is(rows(db, 'SELECT count(*) AS n FROM mentions')[0].n, 3)
  } finally { await web.close() }
})

test('denied: a denied friend brings nobody in at hop 1', async t => {
  const { web, db } = await setup()
  try {
    const env = deniedEnv(db, web.domain('bob'))
    const feed = parseFeed(await (await worker.fetch(new Request(`https://blogroll.example/mentions/${web.domain('alice')}.xml`), env)).text(), { url: 'x' })
    t.deepEqual(feed, [])
  } finally { await web.close() }
})

test('denied: no feed, no embed data, no check, and nothing queued for them', async t => {
  const db = makeDb()
  const env = deniedEnv(db, 'awful.example')
  t.is((await worker.fetch(new Request('https://blogroll.example/mentions/awful.example.xml'), env)).status, 404)
  t.is((await worker.fetch(new Request('https://blogroll.example/mentions/for?url=https%3A%2F%2Fblog.awful.example%2Fp'), env)).status, 404)
  t.is((await worker.fetch(new Request('https://blogroll.example/check?domain=awful.example', { headers: { 'x-toilet-paper': 'over' } }), env)).status, 404)
  t.deepEqual(rows(db, 'SELECT * FROM blogs'), [])
})

// busy embeds: cached per data center so a page view doesn't read D1

const ctx = () => { const waits = []; return { waits, waitUntil: promise => waits.push(promise) } }

test('cache: the same embed request twice reads D1 once', async t => {
  const { web, db } = await setup()
  const cache = makeCache()
  try {
    await withCache(cache, async () => {
      const page = `https://blogroll.example/mentions/for?url=${encodeURIComponent(`${web.home('alice')}posts/1`)}`
      const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
      const c1 = ctx()
      const first = await (await worker.fetch(new Request(page), env, c1)).json()
      await Promise.all(c1.waits)
      const queries = db.queries
      const second = await (await worker.fetch(new Request(page), env, ctx())).json()
      t.deepEqual(second, first)
      t.is(db.queries, queries)
    })
  } finally { await web.close() }
})

test('cache: the mentions feed is cached too, each url on its own', async t => {
  const { web, db } = await setup()
  const cache = makeCache()
  try {
    await withCache(cache, async () => {
      const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
      for (const path of [`/mentions/${web.domain('alice')}.xml`, `/mentions/${web.domain('bob')}.xml`]) {
        const context = ctx()
        await worker.fetch(new Request(`https://blogroll.example${path}`), env, context)
        await Promise.all(context.waits)
      }
      t.is(cache.store.size, 2)
    })
  } finally { await web.close() }
})

test('cache: errors and the check are never cached', async t => {
  const cache = makeCache()
  await withCache(cache, async () => {
    const env = { DB: makeDb() }
    for (const path of ['/mentions/for?url=nope', '/mentions/a..b.xml', '/check?domain=nope']) {
      const context = ctx()
      await worker.fetch(new Request(`https://blogroll.example${path}`), env, context)
      await Promise.all(context.waits)
    }
    t.is(cache.store.size, 0)
  })
})

// your circle as opml: subscribe to everyone who can mention you

test('circle opml: your roll and your friends\' rolls, ready for a feed reader', async t => {
  const { web, db } = await setup()
  try {
    const res = await worker.fetch(new Request(`https://blogroll.example/circle/${web.domain('alice')}.opml`), { DB: db, DOMAIN_NAME: 'blogroll.example' })
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /opml|xml/)
    const roll = parseBlogroll(await res.text())
    t.deepEqual(roll.map(blog => [blog.domain, blog.url]), [
      [web.domain('bob'), web.feed('bob')],
      [web.domain('carol'), web.feed('carol')]
    ])
  } finally { await web.close() }
})

// your roll alone as opml, whatever form you published it in: your reading
// list, live

// three friends with 40 picks each: more blogs than D1 takes in one query
test('circle opml: a circle bigger than one query can hold', async t => {
  const blogs = { alice: { roll: ['f1', 'f2', 'f3'] } }
  for (const friend of ['f1', 'f2', 'f3']) {
    blogs[friend] = { roll: Array.from({ length: 40 }, (_, i) => `${friend}p${i}`) }
    for (const pal of blogs[friend].roll) blogs[pal] = {}
  }
  const { web, get } = await setup(blogs)
  try {
    const res = await get(`/circle/${web.domain('alice')}.opml`)
    t.is(res.status, 200)
    t.is((await res.text()).match(/<outline /g).length, 123)
  } finally { await web.close() }
})

test('roll opml: just your roll, no friends\' picks', async t => {
  const { web, db } = await setup()
  try {
    const res = await worker.fetch(new Request(`https://blogroll.example/roll/${web.domain('alice')}.opml`), { DB: db })
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /opml/)
    t.deepEqual(parseBlogroll(await res.text()).map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

// a roll listing home pages hands the reader the feeds the cron found, not
// the pages: not every reader looks a feed up
test('roll opml: the feeds found for home pages, not the pages', async t => {
  const blogs = pals()
  blogs.alice.rollFormat = 'text'
  const { web, get } = await setup(blogs)
  try {
    t.deepEqual(parseBlogroll(await (await get(`/roll/${web.domain('alice')}.opml`)).text()).map(blog => blog.url), [web.feed('bob')])
  } finally { await web.close() }
})

// the live roll: who you read, freshest post first, for a /blogroll page
const DAY = 86400000
const living = () => ({
  alice: { roll: ['bob', 'carol', 'dave'], rollFormat: 'text' },
  bob: { posts: [{ slug: 'old', title: 'Old one', date: new Date(NOW - 9 * DAY).toUTCString() }, { slug: 'newer', title: 'Newer one', date: new Date(NOW - 3 * DAY).toUTCString() }] },
  carol: { posts: [{ slug: 'fresh', title: 'Fresh & new', date: new Date(NOW - DAY).toUTCString() }] },
  dave: { posts: [] }
})

test('roll json: your roll, freshest post first, each with its newest post', async t => {
  const { web, get } = await setup(living())
  try {
    const res = await get(`/roll/${web.domain('alice')}.json`)
    t.is(res.status, 200)
    t.is(res.headers.get('access-control-allow-origin'), '*')
    const roll = await res.json()
    t.deepEqual(roll.map(blog => blog.domain), [web.domain('carol'), web.domain('bob'), web.domain('dave')])
    t.deepEqual(roll[0], {
      domain: web.domain('carol'),
      home: web.home('carol'),
      title: 'carol',
      post: { title: 'Fresh & new', url: web.post('carol', 'fresh'), date: new Date(NOW - DAY).toISOString() },
      updated: new Date(NOW - DAY).toISOString(),
      image: null,
      color: roll[0].color,
      mentions: false
    })
    t.is(roll[1].post.url, web.post('bob', 'newer'))
    t.is(roll[2].post, null)
  } finally { await web.close() }
})

// an untitled post (a micro-post) is headlined by its first line, as notes
// are. no words at all (a photo), and it's just when
test('roll json: an untitled newest post shows its first line', async t => {
  const blogs = living()
  Object.assign(blogs.carol.posts[0], { title: '', text: '<p>Short thought, <a href="https://x.example/">linked</a>.</p><p>More.</p>' })
  Object.assign(blogs.bob.posts[1], { title: '', text: '<p><img src="/a.jpg"></p>' })
  const { web, get } = await setup(blogs)
  try {
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    const carol = roll.find(blog => blog.domain === web.domain('carol'))
    t.deepEqual([carol.post.title, carol.post.url], ['Short thought, https://x.example/.', web.post('carol', 'fresh')])
    const bob = roll.find(blog => blog.domain === web.domain('bob'))
    t.is(bob.post, null)
    t.ok(bob.updated)
  } finally { await web.close() }
})

test('roll json: a feed that breaks keeps showing its last post', async t => {
  const { web, db, get } = await setup(living())
  try {
    web.blogs.carol.status = { '/feed.xml': 500, '/': 500 }
    await drain(db, NOW + 7 * 3600000)
    t.is(rows(db, 'SELECT feed_status FROM blogs WHERE domain = ?', web.domain('carol'))[0].feed_status, 'error')
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.is(roll.find(blog => blog.domain === web.domain('carol')).post.title, 'Fresh & new')
  } finally { await web.close() }
})

test('roll json: the feed\'s own image, their avatar or logo; a post\'s never; a color either way', async t => {
  const blogs = living()
  blogs.carol.posts[0].text = '<p><img src="/img/fresh.jpg"> words</p>'
  blogs.bob.image = 'https://bob.example/logo.png'
  const { web, get } = await setup(blogs)
  try {
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.deepEqual(roll.map(blog => blog.image), [null, 'https://bob.example/logo.png', null])
    t.ok(roll.every(blog => /^#[0-9a-f]{6}$/.test(blog.color)))
  } finally { await web.close() }
})

test('roll json: a blog in a folder links where its feed says it lives; a feed pointing off its own site doesn\'t move it', async t => {
  const blogs = living()
  blogs.bob.feedHome = '/blog/'
  blogs.carol.feedHome = 'https://elsewhere.example/'
  const { web, get } = await setup(blogs)
  try {
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    const homeOf = name => roll.find(blog => blog.domain === web.domain(name)).home
    t.deepEqual(['bob', 'carol', 'dave'].map(homeOf), [`${web.home('bob')}blog/`, web.home('carol'), web.home('dave')])
  } finally { await web.close() }
})

// blogs read before the newest post was kept still have its date
test('roll json: no newest post on file yet, the date the cron already had still sorts and shows', async t => {
  const { web, db, get } = await setup(living())
  try {
    db.sqlite.prepare('UPDATE blogs SET post_title = NULL, post_url = NULL, post_date = NULL').run()
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.deepEqual(roll.map(blog => blog.domain), [web.domain('carol'), web.domain('bob'), web.domain('dave')])
    t.deepEqual([roll[0].post, roll[0].updated], [null, new Date(NOW - DAY).toISOString()])
  } finally { await web.close() }
})

// a mentions feed from this blogroll is a guest, not a blog: the embed rings it.
// the same path on anyone else's site is just a feed
// guests sit on the roll beside blogs, each read from our own tables: never
// fetched, and no two share anything
test('roll json: guests show beside blogs, each with its own newest post', async t => {
  const web = await makeWeb({
    alice: {},
    bob: { image: 'https://bob.example/me.png', posts: [{ slug: 'hi', title: 'Hi Alice', categories: ['RSS'], links: ['alice'] }] }
  })
  try {
    const roll = [web.home('bob'), 'https://blogroll.example/mentions/' + web.domain('alice') + '.xml', 'https://blogroll.example/tags/rss.xml', 'https://blogroll.example/tags/fkr.xml']
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(roll.join('\n'))}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    for (let i = 0; i < 100; i++) if ((await runQueue(db, { now: NOW, budget: 1000, queries: 1000, domain: 'blogroll.example' })).idle) break
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
    const shown = await (await worker.fetch(new Request(`https://blogroll.example/roll/${web.domain('alice')}.json`), env)).json()
    const guests = shown.filter(entry => entry.guest)
    const mentions = guests.find(entry => entry.guest === 'mentions')
    t.is(mentions.home, `https://blogroll.example/mentions/${web.domain('alice')}`)
    t.is(mentions.mentions, true)
    t.deepEqual([mentions.post.url, mentions.post.domain, mentions.image], [web.post('bob', 'hi'), web.domain('bob'), 'https://bob.example/me.png'])
    const rss = guests.find(entry => entry.tag === 'rss')
    t.deepEqual([rss.guest, rss.title, rss.home, rss.mentions, rss.image], ['tag', '#rss', 'https://blogroll.example/tags/rss', false, null])
    t.deepEqual([rss.post.url, rss.post.domain], [web.post('bob', 'hi'), web.domain('bob')])
    const quiet = guests.find(entry => entry.tag === 'fkr')
    t.is(quiet.post, null)
    t.is(new Set(shown.map(entry => entry.color)).size, 4)
  } finally { await web.close() }
})
// gray reads as no color at all: every blog gets a real one
test('roll json: no blog is ever gray', async t => {
  const names = Array.from({ length: 30 }, (_, i) => `hue${i}`)
  const blogs = { alice: { roll: names } }
  for (const name of names) blogs[name] = { posts: [] }
  const { web, get } = await setup(blogs)
  try {
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    for (const { color } of roll) {
      const [red, green, blue] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16))
      t.ok(Math.max(red, green, blue) - Math.min(red, green, blue) > 40, `${color} is gray`)
    }
  } finally { await web.close() }
})

test('roll json: no two blogs on a roll share a color, until there are more blogs than colors', async t => {
  const names = Array.from({ length: 11 }, (_, i) => `pal${i}`)
  const blogs = { alice: { roll: names } }
  for (const name of names) blogs[name] = { posts: [] }
  const { web, get } = await setup(blogs)
  try {
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.is(new Set(roll.map(blog => blog.color)).size, 11)
  } finally { await web.close() }
})

test('roll json: past eleven, the colors go round evenly', async t => {
  const names = Array.from({ length: 25 }, (_, i) => `lap${i}`)
  const blogs = { alice: { roll: names } }
  for (const name of names) blogs[name] = { posts: [] }
  const { web, get } = await setup(blogs)
  try {
    const roll = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    const counts = Object.values(roll.reduce((tally, blog) => ({ ...tally, [blog.color]: (tally[blog.color] || 0) + 1 }), {}))
    t.deepEqual([roll.length, Math.min(...counts), Math.max(...counts)], [25, 2, 3])
  } finally { await web.close() }
})

// the live roll catches up when someone looks at it, not only when the cron
// comes round. the view gets what's on file; the next one gets the update
const later = () => {
  const waits = []
  return { ctx: { waitUntil: promise => waits.push(promise) }, done: () => Promise.all(waits) }
}
const today = (slug, title) => ({ slug, title, date: new Date().toUTCString() })

test('roll json: a friend\'s new post shows on the next view, without waiting for the cron', async t => {
  const { web, get } = await setup(living())
  try {
    web.blogs.bob.posts.unshift(today('today', 'Today'))
    const bg = later()
    const first = await (await get(`/roll/${web.domain('alice')}.json`, bg.ctx)).json()
    t.is(first[0].domain, web.domain('carol'))
    await bg.done()
    const next = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.deepEqual([next[0].domain, next[0].post.title], [web.domain('bob'), 'Today'])
  } finally { await web.close() }
})

test('roll json: a blog just added to the roll shows on the next view', async t => {
  const { web, get } = await setup(living())
  try {
    web.blogs.erin = { posts: [today('hello', 'Hello')] }
    web.blogs.alice.roll.push('erin')
    await get(`/roll/${web.domain('alice')}.json`)
    const next = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.deepEqual([next[0].domain, next[0].post.title], [web.domain('erin'), 'Hello'])
  } finally { await web.close() }
})

// every view would be a knock on every blog on the roll: once per 15 minutes
test('roll json: views close together look at the roll\'s blogs once', async t => {
  const { web, get } = await setup(living())
  try {
    const feedHits = () => web.hitsFor('bob').filter(hit => hit.endsWith('/feed.xml')).length
    const before = feedHits()
    await get(`/roll/${web.domain('alice')}.json`)
    const after = feedHits()
    await get(`/roll/${web.domain('alice')}.json`)
    t.deepEqual([after - before, feedHits() - after], [1, 0])
  } finally { await web.close() }
})

test('roll json: a roll that won\'t load on a view keeps the one on file', async t => {
  const { web, get } = await setup(living())
  try {
    web.blogs.alice.status = { '/': 500 }
    await get(`/roll/${web.domain('alice')}.json`)
    const next = await (await get(`/roll/${web.domain('alice')}.json`)).json()
    t.is(next.length, 3)
  } finally { await web.close() }
})

// a reader subscribing to the opml may knock first
test('circle opml: a HEAD gets the same answer, no body', async t => {
  const { web, db } = await setup()
  try {
    const res = await worker.fetch(new Request(`https://blogroll.example/circle/${web.domain('alice')}.opml`, { method: 'HEAD' }), { DB: db })
    t.is(res.status, 200)
    t.match(res.headers.get('content-type'), /opml/)
    t.is(await res.text(), '')
  } finally { await web.close() }
})

test('circle opml: blogs go by their names, a feed reader shows them', async t => {
  const { web, db } = await setup()
  try {
    const res = await worker.fetch(new Request(`https://blogroll.example/circle/${web.domain('alice')}.opml`), { DB: db })
    t.deepEqual(parseBlogroll(await res.text()).map(blog => blog.title), ['bob', 'carol'])
  } finally { await web.close() }
})

test('circle opml: a roll with no names falls back to the domain', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'], rollFormat: 'text' }, bob: {} })
  const db = makeDb()
  try {
    await register(db, web.home('alice'), NOW)
    await drain(db)
    const res = await worker.fetch(new Request(`https://blogroll.example/circle/${web.domain('alice')}.opml`), { DB: db })
    t.deepEqual(parseBlogroll(await res.text()).map(blog => blog.title), [web.domain('bob')])
  } finally { await web.close() }
})

// every mention of a blog, for a /mentions page

// a blog not set up has no roll anywhere: a 404 the embed can read from any site
test('roll and circle: no roll, no file, wherever you ask', async t => {
  for (const path of ['/roll/nobody.example.json', '/roll/nobody.example.opml', '/circle/nobody.example.opml']) {
    const res = await worker.fetch(new Request(`https://blogroll.example${path}`), { DB: makeDb() })
    t.deepEqual([res.status, res.headers.get('access-control-allow-origin')], [404, '*'], path)
  }
})

// one deny list, every way a roll goes out
test('roll and circle: denied blogs are left out of the roll json and both opmls', async t => {
  const { web, db } = await setup()
  try {
    const env = deniedEnv(db, web.domain('carol'))
    const domains = async (path, read) => read(await (await worker.fetch(new Request(`https://blogroll.example${path}`), env)).text())
    const fromOpml = text => parseBlogroll(text).map(blog => blog.domain)
    t.deepEqual(await domains(`/circle/${web.domain('alice')}.opml`, fromOpml), [web.domain('bob')])
    t.deepEqual(await domains(`/roll/${web.domain('alice')}.opml`, fromOpml), [web.domain('bob')])
    t.deepEqual(await domains(`/roll/${web.domain('alice')}.json`, text => JSON.parse(text).map(blog => blog.domain)), [web.domain('bob')])
    const env2 = deniedEnv(db, web.domain('bob'))
    t.deepEqual(parseBlogroll(await (await worker.fetch(new Request(`https://blogroll.example/roll/${web.domain('alice')}.opml`), env2)).text()), [])
  } finally { await web.close() }
})

test('all: every mention of the blog, newest first, with which page it linked', async t => {
  const { web, get } = await setup()
  try {
    const res = await get(`/mentions/${web.domain('alice')}.json`)
    t.is(res.status, 200)
    t.is(res.headers.get('access-control-allow-origin'), '*')
    const all = await res.json()
    t.is(all.length, 3)
    t.deepEqual(Object.keys(all[0]).sort(), ['from_date', 'from_domain', 'from_post', 'from_title', 'to_url', 'via'])
    t.deepEqual(all.map(mention => mention.to_url).sort(), [`${web.home('alice')}`, `${web.home('alice')}posts/1`, `${web.home('alice')}posts/1/`].sort())
  } finally { await web.close() }
})

test('all: only the current circle', async t => {
  const { web, db, get } = await setup()
  try {
    web.blogs.bob.roll = []
    await drain(db, NOW + ROLL_EVERY)
    const all = await (await get(`/mentions/${web.domain('alice')}.json`)).json()
    t.deepEqual(all.map(mention => mention.from_domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('all: a blog we do not serve is an empty list, and queues a check', async t => {
  const db = makeDb()
  const res = await worker.fetch(new Request('https://blogroll.example/mentions/new.blog.json'), { DB: db })
  t.deepEqual(await res.json(), [])
  t.is(rows(db, 'SELECT domain FROM blogs')[0].domain, 'new.blog')
})

test('all: denied or junk is a 404', async t => {
  t.is((await worker.fetch(new Request('https://blogroll.example/mentions/a..b.json'), { DB: makeDb() })).status, 404)
  t.is((await worker.fetch(new Request('https://blogroll.example/mentions/awful.example.json'), deniedEnv(makeDb(), 'awful.example'))).status, 404)
})

// 42: the roll's number, and the feed's, page's and json's
test('42: the feed, page and json each show the newest 42 mentions', async t => {
  // the cron reads 20 posts a feed, so 43 takes three blogs
  const posts = count => Array.from({ length: count }, (unused, i) => ({ slug: `p${i}`, title: `Post ${i}`, links: ['alice'] }))
  const { web, get } = await setup({ alice: { roll: ['bob', 'carol', 'dave'] }, bob: { posts: posts(20) }, carol: { posts: posts(20) }, dave: { posts: posts(3) } })
  try {
    const items = await feedOf(await get(`/mentions/${web.domain('alice')}.xml`))
    t.is(items.length, 42)
    const html = await (await get(`/mentions/${web.domain('alice')}`)).text()
    t.is((html.match(/<li>/g) || []).length, 42)
    t.is((await (await get(`/mentions/${web.domain('alice')}.json`)).json()).length, 42)
  } finally { await web.close() }
})

// a pub's line is its first item: a ranked feed (lemmy's Active, Hot) puts its
// top story there, and the newest post is just noise. never in the circle
test('roll json: a pub shows its top story, read on a look, and never mentions anyone', async t => {
  const web = await makeWeb({
    alice: {},
    bob: { posts: [{ slug: 'hi', title: 'Hi' }] },
    news: {
      image: 'https://news.example/logo.png',
      posts: [
        { slug: 'top', title: 'Top story', date: 'Wed, 09 Dec 2026 08:00:00 GMT', links: ['alice'] },
        { slug: 'new', title: 'Newest', date: 'Thu, 10 Dec 2026 11:00:00 GMT', links: ['alice'] }
      ]
    }
  })
  try {
    const lines = [web.home('bob'), `[The News](${web.feed('news')}#pub)`]
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(lines.join('\n'))}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    await drain(db)
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
    const view = async () => (await worker.fetch(new Request(`https://blogroll.example/roll/${web.domain('alice')}.json`), env)).json()
    await view()
    const pub = (await view()).find(entry => entry.guest === 'pub')
    t.deepEqual([pub.title, pub.home, pub.image, pub.mentions], ['The News', `https://blogroll.example/pubs/${encodeURIComponent(web.feed('news'))}`, 'https://news.example/logo.png', false])
    t.deepEqual([pub.post.title, pub.post.url, pub.updated], ['Top story', web.post('news', 'top'), '2026-12-09T08:00:00.000Z'])
    const circle = await (await worker.fetch(new Request(`https://blogroll.example/circle/${web.domain('alice')}.opml`), env)).text()
    t.ok(!circle.includes(web.domain('news')), 'a pub is not in the circle')
    t.deepEqual(rows(db, 'SELECT * FROM mentions'), [])
  } finally { await web.close() }
})

// a pub's page: its stories in the feed's own order, each to what the feed
// links, its outlet to the article. from what the last look kept: a visit
// never fetches anything
test('pub page: the stories in order, each with its outlet, and never a fetch', async t => {
  const web = await makeWeb({
    alice: {},
    news: {
      posts: [
        { slug: 'top', title: 'Top story', date: 'Wed, 09 Dec 2026 08:00:00 GMT', enclosure: { url: 'https://paper.example/top', type: 'text/html' }, picture: 'https://img.example/top.jpg' },
        { slug: 'next', title: 'Next <story>', date: 'Thu, 10 Dec 2026 11:00:00 GMT' }
      ]
    }
  })
  try {
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(`${web.feed('news')}#pub`)}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    await drain(db)
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
    const get = path => worker.fetch(new Request(`https://blogroll.example${path}`), env)
    await get(`/roll/${web.domain('alice')}.json`)
    const pub = (await (await get(`/roll/${web.domain('alice')}.json`)).json()).find(entry => entry.guest === 'pub')
    // the headline is what the feed links: the pub you chose, comments and all
    t.is(pub.post.url, web.post('news', 'top'))
    const before = web.hits.length
    const res = await get(new URL(pub.home).pathname)
    t.is(res.status, 200)
    const html = await res.text()
    t.ok(html.indexOf(`<a href="${web.post('news', 'top')}" rel="nofollow ugc">Top story</a>`) >= 0, 'the headline, to the feed\'s own link')
    t.ok(html.indexOf(web.post('news', 'top')) < html.indexOf(web.post('news', 'next')), 'feed order')
    t.ok(html.includes('rel="nofollow ugc"'))
    t.ok(html.includes('Next &lt;story&gt;'))
    // its own picture, or its source's letter, as tag pages show a blog
    t.ok(html.includes('<img class="post-pic" src="https://img.example/top.jpg"'), 'the story\'s picture')
    // the outlet: the article itself when the item carries one, else its homepage
    t.ok(html.includes('<a class="pub-outlet" href="https://paper.example/top" rel="nofollow ugc">paper.example</a>'), 'the outlet, to the article')
    t.ok(html.includes(`<a class="pub-outlet" href="${web.home('news')}" rel="nofollow ugc">${web.domain('news')}</a>`), 'no article: the outlet\'s homepage')
    t.ok(/<svg class="post-pic"[^]*?>N<\/text>/.test(html), 'no picture: the source\'s letter')
    t.is(web.hits.length, before, 'nothing fetched')
    t.is((await get(`/pubs/${encodeURIComponent('https://elsewhere.example/feed.xml')}`)).status, 404)
    t.is(web.hits.length, before, 'an unknown pub is never fetched either')
  } finally { await web.close() }
})

// notes: someone's short posts. untitled, so each is headlined by its first
// line, on the roll and the page, each going to the original. their words
// are theirs: only the line is kept. their picture beside each
test('notes: first lines on the roll and the page, never the words, and never a fetch', async t => {
  const long = 'word '.repeat(40).trim()
  const web = await makeWeb({
    alice: {},
    wight: {
      image: 'https://cdn.example/wight.png',
      posts: [
        { slug: 'new', title: '', date: 'Thu, 10 Dec 2026 11:00:00 GMT', text: `<p>${long}</p><p>see <a href="https://paper.example/a?b=1&amp;c=2">paper.example/a</a> &lt;3</p>` },
        { slug: 'old', title: '', date: 'Wed, 09 Dec 2026 08:00:00 GMT', text: '<p>Older.</p>' }
      ]
    }
  })
  try {
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(`${web.feed('wight')}#notes`)}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    await drain(db)
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
    const get = path => worker.fetch(new Request(`https://blogroll.example${path}`), env)
    await get(`/roll/${web.domain('alice')}.json`)
    const notes = (await (await get(`/roll/${web.domain('alice')}.json`)).json()).find(entry => entry.guest === 'notes')
    t.deepEqual([notes.home, notes.image, notes.mentions, notes.updated], [`https://blogroll.example/notes/${encodeURIComponent(web.feed('wight'))}`, 'https://cdn.example/wight.png', false, '2026-12-10T11:00:00.000Z'])
    // a headline is a line: cut at a word, well short of the whole post
    t.ok(notes.post.title.length <= 81 && notes.post.title.startsWith('word word') && notes.post.title.endsWith('…'), notes.post.title)
    t.is(notes.post.url, web.post('wight', 'new'))
    const before = web.hits.length
    const res = await get(new URL(notes.home).pathname)
    t.is(res.status, 200)
    const html = await res.text()
    t.ok(html.includes(`<a href="${web.post('wight', 'new')}" rel="nofollow ugc">${notes.post.title}</a>`), 'the first line, to the original')
    t.ok(html.includes(`<a href="${web.post('wight', 'old')}" rel="nofollow ugc">Older.</a> · <time>2026-12-09</time>`), 'a short one whole, and its date')
    t.ok(!html.includes(long) && !html.includes('paper.example'), 'never the rest of the words')
    t.ok(!rows(db, 'SELECT stories FROM pubs')[0].stories.includes('paper.example'), 'nor kept')
    t.ok(html.indexOf('word word') < html.indexOf('Older.'), 'newest first')
    t.ok(html.includes('<img class="post-pic" src="https://cdn.example/wight.png"'), 'their picture')
    t.is(web.hits.length, before, 'nothing fetched')
    t.is((await get(`/notes/${encodeURIComponent('https://elsewhere.example/feed.xml')}`)).status, 404)
  } finally { await web.close() }
})

// a hashtag's feed is many people, and mastodon names none of them: whose
// each post is comes from its address. a person's own feed doesn't repeat it
test('notes: a hashtag feed says whose each post is, from its address', async t => {
  const web = await makeWeb({
    alice: {},
    osr: {
      posts: [
        { slug: 'a', title: '', text: '<p>One.</p>', url: 'https://ludo.example/@Whidou/1' },
        { slug: 'b', title: '', text: '<p>Two.</p>', url: 'https://dice.example/@Wightbred/2' }
      ]
    }
  })
  try {
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(`${web.feed('osr')}#notes`)}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    await drain(db)
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
    const get = path => worker.fetch(new Request(`https://blogroll.example${path}`), env)
    await get(`/roll/${web.domain('alice')}.json`)
    const html = await (await get(`/notes/${encodeURIComponent(web.feed('osr'))}`)).text()
    t.ok(html.includes('@Whidou@ludo.example') && html.includes('@Wightbred@dice.example'))
  } finally { await web.close() }
})

test('notes: whose a post is, only when it isn\'t the feed\'s own person', t => {
  t.is(authorOf('https://dice.example/@Wightbred/2', 'https://dice.example/@Wightbred'), null)
  t.is(authorOf('https://dice.example/@Wightbred/2', 'https://dice.example/tags/osr'), '@Wightbred@dice.example')
  t.is(authorOf('https://blog.example/posts/2', 'https://blog.example/'), null)
})

// your roll in a reader: everything on it, in its order, each at its own
// feed. a pub is its raw feed: a reader flattens it, and that's the reader's
// lesson to teach. the circle stays blogs: it's who can mention you
test('roll opml: guests come along, each at its own feed, in roll order', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ slug: 'hi' }] }, news: { posts: [{ slug: 'top' }] } })
  try {
    const lines = [web.home('bob'), 'https://blogroll.example/tags/rss.xml', `${web.feed('news')}#pub`, `https://blogroll.example/mentions/${web.domain('alice')}.xml`]
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(lines.join('\n'))}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    for (let i = 0; i < 100; i++) if ((await runQueue(db, { now: NOW, budget: 1000, queries: 1000, domain: 'blogroll.example' })).idle) break
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example' }
    const feedsIn = async path => [...(await (await worker.fetch(new Request(`https://blogroll.example${path}`), env)).text()).matchAll(/xmlUrl="([^"]*)"/g)].map(([, url]) => url)
    t.deepEqual(await feedsIn(`/roll/${web.domain('alice')}.opml`), [web.feed('bob'), 'https://blogroll.example/tags/rss.xml', web.feed('news'), `https://blogroll.example/mentions/${web.domain('alice')}.xml`])
    t.deepEqual(await feedsIn(`/circle/${web.domain('alice')}.opml`), [web.feed('bob')])
  } finally { await web.close() }
})

// a look at a roll has one fetch budget. blogs get read by the cron anyway,
// pubs only here: so pubs go first, or a full roll would leave them stale
test('roll json: a pub is read even when the blogs use up the look\'s budget', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{}] }, carol: { posts: [{}] }, dave: { posts: [{}] }, news: { posts: [{ slug: 'top', title: 'Top story' }] } })
  try {
    const lines = [web.home('bob'), web.home('carol'), web.home('dave'), `${web.feed('news')}#pub`]
    web.blogs.alice = { rollLink: `data:text/plain,${encodeURIComponent(lines.join('\n'))}` }
    const db = makeDb()
    await register(db, web.home('alice'), NOW)
    await drain(db)
    // the homepage, then room for two more
    const env = { DB: db, DOMAIN_NAME: 'blogroll.example', FETCH_BUDGET: '3' }
    const view = async () => (await worker.fetch(new Request(`https://blogroll.example/roll/${web.domain('alice')}.json`), env)).json()
    await view()
    const pub = (await view()).find(entry => entry.guest === 'pub')
    t.is(pub.post?.title, 'Top story')
  } finally { await web.close() }
})
