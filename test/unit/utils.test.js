import { unit as test } from '../testpup.js'
import { sameBlog, blogDomain, bareHost, mapPool } from '../../worker/utils.js'

test('blogDomain: site url, then post urls, then the feed itself', t => {
  t.is(blogDomain('https://feeds.feedburner.com/x', { siteUrl: 'https://www.real.blog/' }), 'real.blog')
  t.is(blogDomain('https://feeds.feedburner.com/x', { posts: [{ url: 'https://real.blog/p' }] }), 'real.blog')
  t.is(blogDomain('https://real.blog/feed', {}), 'real.blog')
})

// dupes

test('sameBlog: www, scheme and feed path do not make a new blog', t => {
  const have = ['https://example.com/feed', 'https://other.blog/rss.xml']
  t.is(sameBlog('http://www.example.com/rss.xml', have), 'https://example.com/feed')
  t.is(sameBlog('https://Example.com/atom.xml', have), 'https://example.com/feed')
  t.is(sameBlog('https://sub.example.com/feed', have), null)
  t.is(sameBlog('not a url', have), null)
})

test('bareHost: no www, lowercase, empty for junk', t => {
  t.is(bareHost('https://WWW.Example.com/x'), 'example.com')
  t.is(bareHost('mailto:me@x.com'), '')
  t.is(bareHost(undefined), '')
})

test('bareHost: keeps a port, localhost blogs are different blogs', t => {
  t.is(bareHost('http://alice.localhost:8787/feed.xml'), 'alice.localhost:8787')
  t.is(bareHost('https://example.com:443/x'), 'example.com')
})

test('mapPool: keeps order, never runs more than n at once', async t => {
  let running = 0
  let most = 0
  const out = await mapPool([5, 1, 4, 2, 3], 2, async n => {
    running++
    most = Math.max(most, running)
    await new Promise(resolve => setTimeout(resolve, n * 3))
    running--
    return n * 10
  })
  t.deepEqual(out, [50, 10, 40, 20, 30])
  t.is(most, 2)
  t.deepEqual(await mapPool([], 6, async n => n), [])
})
