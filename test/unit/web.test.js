import { unit as test } from '../testpup.js'
import { makeWeb } from '../helpers/web.js'
import { parseBlogroll } from '../../worker/blogroll.js'
import { parseFeed } from '../../worker/feedParser.js'

const get = async url => {
  const res = await fetch(url)
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text() }
}

test('makeWeb: every blog is its own host', async t => {
  const web = await makeWeb({ alice: {}, bob: {} })
  try {
    t.match(web.domain('alice'), /^alice\.localhost:\d+$/)
    t.is(web.home('bob'), `http://${web.domain('bob')}/`)
    t.not(web.domain('alice'), web.domain('bob'))
  } finally { await web.close() }
})

test('makeWeb: a roll means a rel=blogroll link on the homepage', async t => {
  const web = await makeWeb({ alice: { roll: [] }, bob: {} })
  try {
    const alice = await get(web.home('alice'))
    t.match(alice.body, /<link rel="blogroll" type="text\/x-opml" href="\/blogroll\.opml">/)
    t.match(alice.body, /<link rel="alternate" type="application\/rss\+xml" href="\/feed\.xml">/)
    const bob = await get(web.home('bob'))
    t.falsy(bob.body.includes('rel="blogroll"'))
    t.is((await get(`${web.home('bob')}blogroll.opml`)).status, 404)
  } finally { await web.close() }
})

test('makeWeb: rollLink points the tag anywhere', async t => {
  const web = await makeWeb({ alice: { rollLink: 'data:,https://x.blog' } })
  try {
    t.contains((await get(web.home('alice'))).body, '<link rel="blogroll" href="data:,https://x.blog">')
  } finally { await web.close() }
})

test('makeWeb: the opml roll parses to the friends, in order', async t => {
  const web = await makeWeb({ alice: { roll: ['carol', 'bob'] }, bob: {}, carol: {} })
  try {
    const roll = parseBlogroll((await get(`${web.home('alice')}blogroll.opml`)).body)
    t.deepEqual(roll.map(blog => [blog.domain, blog.url]), [
      [web.domain('carol'), web.feed('carol')],
      [web.domain('bob'), web.feed('bob')]
    ])
  } finally { await web.close() }
})

test('makeWeb: a plain text roll', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'], rollFormat: 'text' }, bob: {} })
  try {
    t.match((await get(web.home('alice'))).body, /<link rel="blogroll" type="text\/plain" href="\/blogroll\.txt">/)
    const roll = parseBlogroll((await get(`${web.home('alice')}blogroll.txt`)).body)
    t.deepEqual(roll.map(blog => blog.domain), [web.domain('bob')])
  } finally { await web.close() }
})

test('makeWeb: posts are in the feed with their links', async t => {
  const web = await makeWeb({
    alice: {},
    bob: { posts: [{ title: 'Hi Alice', links: ['alice', { to: 'alice', path: '/posts/hello' }] }] }
  })
  try {
    const feed = await get(web.feed('bob'))
    t.match(feed.type, /xml/)
    const [post] = parseFeed(feed.body, { url: web.feed('bob') })
    t.is(post.title, 'Hi Alice')
    t.is(post.url, web.post('bob', 'post-1'))
    t.contains(post.content, `href="${web.home('alice')}"`)
    t.contains(post.content, `href="${web.home('alice')}posts/hello"`)
  } finally { await web.close() }
})

test('makeWeb: the post page carries the same links', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ slug: 'hey', links: ['alice'] }] } })
  try {
    const page = await get(web.post('bob', 'hey'))
    t.match(page.type, /html/)
    t.contains(page.body, `href="${web.home('alice')}"`)
  } finally { await web.close() }
})

test('makeWeb: feedLinks make a feed claim links its page does not have', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ links: [], feedLinks: ['alice'] }] } })
  try {
    t.contains((await get(web.feed('bob'))).body, web.home('alice'))
    t.falsy((await get(web.post('bob', 'post-1'))).body.includes(web.home('alice')))
  } finally { await web.close() }
})

test('makeWeb: a truncated feed has no links, the page still does', async t => {
  const web = await makeWeb({ alice: {}, bob: { truncated: true, posts: [{ links: ['alice'] }] } })
  try {
    t.falsy((await get(web.feed('bob'))).body.includes(web.home('alice')))
    t.contains((await get(web.post('bob', 'post-1'))).body, web.home('alice'))
  } finally { await web.close() }
})

test('makeWeb: status overrides break any path', async t => {
  const web = await makeWeb({ bob: { status: { '/feed.xml': 500, '/': 404 } } })
  try {
    t.is((await get(web.feed('bob'))).status, 500)
    t.is((await get(web.home('bob'))).status, 404)
  } finally { await web.close() }
})

test('makeWeb: unknown hosts and paths are 404', async t => {
  const web = await makeWeb({ bob: {} })
  try {
    t.is((await get(web.home('bob').replace('bob.', 'nobody.'))).status, 404)
    t.is((await get(`${web.home('bob')}nope`)).status, 404)
  } finally { await web.close() }
})

test('makeWeb: every request is logged, so tests can count fetches', async t => {
  const web = await makeWeb({ alice: { roll: [] }, bob: {} })
  try {
    await get(web.home('alice'))
    await get(web.feed('bob'))
    t.deepEqual(web.hits, [`${web.domain('alice')}/`, `${web.domain('bob')}/feed.xml`])
    t.is(web.hitsFor('bob').length, 1)
  } finally { await web.close() }
})

test('makeWeb: blogs are live, change one mid-test and the web changes', async t => {
  const web = await makeWeb({ alice: { roll: ['bob'] }, bob: {} })
  try {
    web.blogs.alice.roll = []
    t.deepEqual(parseBlogroll((await get(`${web.home('alice')}blogroll.opml`)).body), [])
    delete web.blogs.alice.roll
    t.falsy((await get(web.home('alice'))).body.includes('rel="blogroll"'))
  } finally { await web.close() }
})

test('makeWeb: a link can be any url', async t => {
  const web = await makeWeb({ bob: { posts: [{ links: ['https://elsewhere.example/x'] }] } })
  try {
    t.contains((await get(web.post('bob', 'post-1'))).body, 'href="https://elsewhere.example/x"')
  } finally { await web.close() }
})

test('makeWeb: a post can claim a url on another host', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ url: 'http://alice.localhost/posts/stolen', links: ['alice'] }] } })
  try {
    const [post] = parseFeed((await get(web.feed('bob'))).body, { url: web.feed('bob') })
    t.is(post.url, 'http://alice.localhost/posts/stolen')
  } finally { await web.close() }
})

test('makeWeb: a post can carry its own text, long enough to read as full', async t => {
  const web = await makeWeb({ bob: { posts: [{ text: '<p>one</p><p>two</p>' }] } })
  try {
    const [post] = parseFeed((await get(web.feed('bob'))).body, { url: web.feed('bob') })
    t.contains(post.content, '<p>one</p><p>two</p>')
    t.falsy(post.content.includes('Words.'))
  } finally { await web.close() }
})

test('makeWeb: a post page can be any html, like a js app shell', async t => {
  const web = await makeWeb({ bob: { posts: [{ slug: 'p', page: '<html><body><div id="app">Loading…</div><script src="/app.js"></script></body></html>' }] } })
  try {
    t.contains((await get(web.post('bob', 'p'))).body, '<div id="app">Loading…</div>')
  } finally { await web.close() }
})

test('makeWeb: a path can redirect, permanently or not', async t => {
  const web = await makeWeb({ bob: { redirect: { '/old.xml': ['/feed.xml', 301] } } })
  try {
    const res = await fetch(`${web.home('bob')}old.xml`, { redirect: 'manual' })
    t.is(res.status, 301)
    t.is(res.headers.get('location'), '/feed.xml')
  } finally { await web.close() }
})
