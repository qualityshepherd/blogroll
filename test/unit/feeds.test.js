import { unit as test } from '../testpup.js'
import { findFeedLink, looksLikeFeed, loadFeed, probeFeed, peekFeed, feedImage, rememberedFeed, peekMarked, MAX_FEED_BYTES, POSTS_KEPT } from '../../worker/feeds.js'
import { makeWeb } from '../helpers/web.js'

test('findFeedLink: rss or atom alternate, resolved', t => {
  t.is(findFeedLink('<link rel="alternate" type="application/rss+xml" href="/feed.xml">', 'https://a.com/'), 'https://a.com/feed.xml')
  t.is(findFeedLink('<link type=application/atom+xml rel=alternate href=atom.xml>', 'https://a.com/blog/'), 'https://a.com/blog/atom.xml')
})

test('findFeedLink: first rss or atom wins, json feeds and comments skipped', t => {
  const html = '<!-- <link rel="alternate" type="application/rss+xml" href="/old.xml"> -->' +
    '<link rel="alternate" type="application/feed+json" href="/feed.json">' +
    '<link rel="alternate" type="application/atom+xml" href="/atom.xml">' +
    '<link rel="alternate" type="application/rss+xml" href="/rss.xml">'
  t.is(findFeedLink(html, 'https://a.com/'), 'https://a.com/atom.xml')
})

test('findFeedLink: nothing usable is null', t => {
  t.is(findFeedLink('<link rel="alternate" hreflang="de" href="/de/">', 'https://a.com/'), null)
  t.is(findFeedLink('<link rel="alternate" type="application/rss+xml" href="javascript:x">', 'https://a.com/'), null)
  t.is(findFeedLink(undefined, 'https://a.com/'), null)
})

test('looksLikeFeed: rss, atom and rdf, past xml junk at the top', t => {
  t.ok(looksLikeFeed('<?xml version="1.0"?><rss version="2.0">'))
  t.ok(looksLikeFeed('\n<?xml version="1.0"?>\n<?xml-stylesheet href="/s.xsl"?>\n<!-- hi -->\n<feed xmlns="http://www.w3.org/2005/Atom">'))
  t.ok(looksLikeFeed('<rdf:RDF xmlns:rdf="x">'))
})

test('looksLikeFeed: an html page is not a feed, even one that says <feed', t => {
  t.falsy(looksLikeFeed('<!doctype html><html><body><feed></body></html>'))
  t.falsy(looksLikeFeed('<?xml version="1.0"?><opml version="2.0">'))
  t.falsy(looksLikeFeed(''))
})

test('loadFeed: a feed url gives posts', async t => {
  const web = await makeWeb({ bob: { posts: [{ title: 'one' }, { title: 'two' }] } })
  try {
    const loaded = await loadFeed(web.feed('bob'))
    t.deepEqual(loaded.posts.map(post => post.title), ['one', 'two'])
    t.is(loaded.url, web.feed('bob'))
    t.is(loaded.error, null)
  } finally { await web.close() }
})

test('loadFeed: a homepage finds its feed, one extra fetch', async t => {
  const web = await makeWeb({ bob: { posts: [{ title: 'one' }] } })
  try {
    const loaded = await loadFeed(web.home('bob'))
    t.deepEqual(loaded.posts.map(post => post.title), ['one'])
    t.is(loaded.url, web.feed('bob'))
    t.is(web.hits.length, 2)
  } finally { await web.close() }
})

test('loadFeed: errors say what broke', async t => {
  const web = await makeWeb({ bob: { status: { '/feed.xml': 500 } }, carol: { status: { '/': 404 } } })
  try {
    t.deepEqual(await loadFeed(web.feed('bob')), { url: web.feed('bob'), posts: [], error: 'http 500', code: 500, moved: null, lastPost: null, title: null, home: null, image: null, newestPost: null })
    t.is((await loadFeed(web.home('bob'))).error, 'http 500')
    t.is((await loadFeed(web.home('carol'))).error, 'http 404')
  } finally { await web.close() }
})

test('loadFeed: a page with no feed link', async t => {
  const web = await makeWeb({ bob: { posts: [{ slug: 'x' }] } })
  try {
    t.is((await loadFeed(web.post('bob', 'x'))).error, 'no feed found')
  } finally { await web.close() }
})

test('loadFeed: the http code, and whether the address has moved', async t => {
  const web = await makeWeb({ bob: { posts: [{}], redirect: { '/old.xml': ['/feed.xml', 301] } } })
  try {
    const now = await loadFeed(web.feed('bob'))
    t.deepEqual([now.code, now.moved], [200, null])
    const old = await loadFeed(`${web.home('bob')}old.xml`)
    t.deepEqual([old.code, old.moved, old.posts.length], [200, 301, 1])
  } finally { await web.close() }
})

// the check page only needs to know a feed works, not what's in it: a full
// parse of 40 feeds blows the free plan's per-request cpu
test('probeFeed: code, moved and a post count, without parsing posts', async t => {
  const web = await makeWeb({ bob: { posts: [{}, {}, {}], redirect: { '/old.xml': ['/feed.xml', 301] } }, carol: {}, dan: { status: { '/feed.xml': 500 } } })
  try {
    const { lastPost, ...bob } = await probeFeed(web.feed('bob'))
    t.deepEqual(bob, { url: web.feed('bob'), count: 3, error: null, code: 200, moved: null })
    t.ok(lastPost)
    t.deepEqual((await probeFeed(`${web.home('bob')}old.xml`)).moved, 301)
    t.is((await probeFeed(web.home('bob'))).count, 3)
    t.is((await probeFeed(web.feed('carol'))).count, 0)
    t.deepEqual(await probeFeed(web.feed('dan')), { url: web.feed('dan'), count: 0, lastPost: null, error: 'http 500', code: 500, moved: null })
  } finally { await web.close() }
})

test('probeFeed: the newest post date, never the feed\'s own last-built date', async t => {
  const old = new Date(Date.UTC(2024, 2, 5)).toUTCString()
  const older = new Date(Date.UTC(2023, 0, 1)).toUTCString()
  const web = await makeWeb({ bob: { posts: [{ date: old }, { date: older }] } })
  try {
    const probe = await probeFeed(web.feed('bob'))
    t.is(probe.lastPost, '2024-03-05T00:00:00.000Z')
  } finally { await web.close() }
})

test('loadFeed: the newest post date too', async t => {
  const web = await makeWeb({ bob: { posts: [{ date: new Date(Date.UTC(2024, 2, 5)).toUTCString() }] } })
  try {
    t.is((await loadFeed(web.feed('bob'))).lastPost, '2024-03-05T00:00:00.000Z')
  } finally { await web.close() }
})

// the feed's own picture, for the live roll
test('feedImage: rss <image>, atom <logo> or <icon>, never a post\'s', t => {
  t.is(feedImage('<rss><channel><title>a</title><image><url><![CDATA[ /me.png ]]></url></image><item></item></channel></rss>', 'https://a.example/feed.xml'), 'https://a.example/me.png')
  t.is(feedImage('<feed><icon>https://b.example/i.png</icon><entry></entry></feed>', 'https://b.example/'), 'https://b.example/i.png')
  t.is(feedImage('<feed><logo>https://b.example/l.png</logo><icon>https://b.example/i.png</icon></feed>', 'https://b.example/'), 'https://b.example/l.png')
  t.is(feedImage('<rss><channel><item><image><url>https://c.example/post.png</url></image></item></channel></rss>', 'https://c.example/'), null)
  t.is(feedImage('<rss><channel><image><url>javascript:alert(1)</url></image></channel></rss>', 'https://c.example/'), null)
})

// wordpress writes & in an image url as &#038;
test('feedImage: escaped ampersands in the address are decoded', t => {
  t.is(feedImage('<rss><channel><image><url>https://i0.wp.com/a.example/me.jpg?fit=32%2C32&#038;ssl=1</url></image><item></item></channel></rss>', 'https://a.example/'), 'https://i0.wp.com/a.example/me.jpg?fit=32%2C32&ssl=1')
})

// scanning every post for links is the cron's heaviest work: a feed past the
// cap is turned away before it costs a run
test('peekMarked: a pub keeps as many stories as a blog keeps posts, in its own order', async t => {
  const stories = Array.from({ length: 50 }, (_, i) => ({ slug: `s${i}`, title: `Story ${i}` }))
  const web = await makeWeb({ news: { posts: stories } })
  try {
    const peek = await peekMarked(web.feed('news'))
    t.is(peek.stories.length, POSTS_KEPT)
    t.deepEqual([peek.stories[0].title, peek.stories.at(-1).title], ['Story 0', `Story ${POSTS_KEPT - 1}`])
  } finally { await web.close() }
})

// a whole archive in one feed: the newest posts are at the top, and that's
// all we use. read up to the cap, keep the posts that came in whole
test('loadFeed: a feed over the size cap reads the posts that fit', async t => {
  const big = '<p>' + 'w '.repeat(5000) + '</p>'
  const posts = count => Array.from({ length: count }, (_, i) => ({ slug: `p${i}`, text: big }))
  const per = 10000
  const web = await makeWeb({ huge: { posts: posts(Math.ceil(MAX_FEED_BYTES / per) + 5) }, fine: { posts: posts(Math.floor(MAX_FEED_BYTES / per) - 20) } })
  try {
    const huge = await loadFeed(web.feed('huge'))
    t.is(huge.error, null)
    t.is(huge.posts.length, POSTS_KEPT)
    t.is(huge.posts[0].url, web.post('huge', 'p0'))
    t.is((await loadFeed(web.feed('fine'))).error, null)
  } finally { await web.close() }
})

// some archives run oldest first: the newest posts are at the bottom
test('loadFeed: a feed over the size cap, oldest first, reads its newest posts', async t => {
  const big = '<p>' + 'w '.repeat(5000) + '</p>'
  const count = Math.ceil(MAX_FEED_BYTES / 10000) + 5
  const start = Date.UTC(2009, 0, 1)
  const posts = Array.from({ length: count }, (_, i) => ({ slug: `p${i}`, text: big, date: new Date(start + i * 86400000).toUTCString() }))
  const web = await makeWeb({ old: { posts } })
  try {
    const feed = await loadFeed(web.feed('old'))
    t.is(feed.error, null)
    t.is(feed.newestPost.url, web.post('old', `p${count - 1}`))
  } finally { await web.close() }
})

// the live roll's quick look reads only a few posts: from the newest end
test('peekFeed: the newest post, whichever end of the feed it\'s at', async t => {
  const start = Date.UTC(2020, 0, 1)
  const posts = Array.from({ length: 30 }, (_, i) => ({ slug: `p${i}`, date: new Date(start + i * 86400000).toUTCString() }))
  const web = await makeWeb({ up: { posts }, down: { posts: [...posts].reverse() } })
  try {
    t.is((await peekFeed(web.feed('up'))).newestPost.url, web.post('up', 'p29'))
    t.is((await peekFeed(web.feed('down'))).newestPost.url, web.post('down', 'p29'))
  } finally { await web.close() }
})

// a roll line that lost its slash (or gained www, or https) is still the same
// line: the feed found from it before still counts. a different page doesn't
test('rememberedFeed: the same address written differently keeps its feed', t => {
  const row = { feed_url: 'https://herman.bearblog.dev/feed/', feed_from: 'https://herman.bearblog.dev/' }
  for (const url of ['https://herman.bearblog.dev', 'http://www.herman.bearblog.dev/', 'https://herman.bearblog.dev/']) {
    t.is(rememberedFeed(row, url), 'https://herman.bearblog.dev/feed/', url)
  }
  t.is(rememberedFeed(row, 'https://herman.bearblog.dev/blog/'), null)
  t.is(rememberedFeed(null, 'https://herman.bearblog.dev/'), null)
})

// fixed dates, so a feed's body (and its etag) only changes when its posts do
const DAY_MS = 86400000
const dated = (count, start = Date.parse('2026-12-01T00:00:00Z')) =>
  Array.from({ length: count }, (_, i) => ({ title: `Post ${i + 1}`, date: new Date(start - i * DAY_MS).toUTCString() }))

test('loadFeed: a whole archive is parsed only as far as its newest 42', async t => {
  const web = await makeWeb({ bob: { posts: dated(100) } })
  try {
    const loaded = await loadFeed(web.feed('bob'))
    t.is(loaded.posts.length, 42)
    t.is(loaded.posts[0].title, 'Post 1')
    t.is(loaded.posts.at(-1).title, 'Post 42')
    t.is(loaded.title, 'bob')
  } finally { await web.close() }
})

test('loadFeed: an archive that runs oldest first keeps its newest 42', async t => {
  const web = await makeWeb({ bob: { posts: dated(100).reverse() } })
  try {
    const loaded = await loadFeed(web.feed('bob'))
    t.is(loaded.posts.length, 42)
    t.deepEqual(loaded.posts.map(post => post.title).sort(), dated(42).map(post => post.title).sort())
  } finally { await web.close() }
})

test('loadFeed: hands back what to ask the server next time', async t => {
  const web = await makeWeb({ bob: { etag: true, posts: dated(2) }, carol: { lastModified: 'Mon, 30 Nov 2026 00:00:00 GMT', posts: dated(2) }, dave: { posts: dated(2) } })
  try {
    const bob = await loadFeed(web.feed('bob'))
    t.is(bob.since.url, web.feed('bob'))
    t.match(bob.since.etag, /^"[0-9a-f]+"$/)
    t.deepEqual(await loadFeed(web.feed('carol')).then(loaded => loaded.since), { url: web.feed('carol'), etag: null, modified: 'Mon, 30 Nov 2026 00:00:00 GMT' })
    t.is((await loadFeed(web.feed('dave'))).since, null)
  } finally { await web.close() }
})

test('loadFeed: an unchanged feed says so, with nothing to parse', async t => {
  const web = await makeWeb({ bob: { etag: true, posts: dated(2) }, carol: { lastModified: 'Mon, 30 Nov 2026 00:00:00 GMT', posts: dated(2) } })
  try {
    for (const name of ['bob', 'carol']) {
      const first = await loadFeed(web.feed(name))
      const again = await loadFeed(web.feed(name), { since: first.since })
      t.is(again.unchanged, true)
      t.is(again.error, null)
      t.deepEqual(again.posts, [])
    }
    t.deepEqual(web.unchangedHits, [`${web.domain('bob')}/feed.xml`, `${web.domain('carol')}/feed.xml`])
  } finally { await web.close() }
})

test('loadFeed: a feed that changed comes back whole', async t => {
  const web = await makeWeb({ bob: { etag: true, posts: dated(2) } })
  try {
    const first = await loadFeed(web.feed('bob'))
    web.blogs.bob.posts = [{ title: 'New', date: 'Wed, 02 Dec 2026 00:00:00 GMT' }, ...dated(2)]
    const again = await loadFeed(web.feed('bob'), { since: first.since })
    t.falsy(again.unchanged)
    t.is(again.posts[0].title, 'New')
  } finally { await web.close() }
})

test('loadFeed: what to ask is only asked of the address it came from', async t => {
  const web = await makeWeb({ bob: { etag: true, posts: dated(2) } })
  try {
    const first = await loadFeed(web.feed('bob'))
    const again = await loadFeed(web.home('bob'), { since: first.since })
    t.falsy(again.unchanged)
    t.is(again.posts.length, 2)
    t.deepEqual(web.unchangedHits, [])
  } finally { await web.close() }
})
