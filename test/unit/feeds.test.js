import { unit as test } from '../testpup.js'
import { findFeedLink, looksLikeFeed, loadFeed } from '../../worker/feeds.js'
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
    const r = await loadFeed(web.feed('bob'))
    t.deepEqual(r.posts.map(p => p.title), ['one', 'two'])
    t.is(r.url, web.feed('bob'))
    t.is(r.error, null)
  } finally { await web.close() }
})

test('loadFeed: a homepage finds its feed, one extra fetch', async t => {
  const web = await makeWeb({ bob: { posts: [{ title: 'one' }] } })
  try {
    const r = await loadFeed(web.home('bob'))
    t.deepEqual(r.posts.map(p => p.title), ['one'])
    t.is(r.url, web.feed('bob'))
    t.is(web.hits.length, 2)
  } finally { await web.close() }
})

test('loadFeed: errors say what broke', async t => {
  const web = await makeWeb({ bob: { status: { '/feed.xml': 500 } }, carol: { status: { '/': 404 } } })
  try {
    t.deepEqual(await loadFeed(web.feed('bob')), { url: web.feed('bob'), posts: [], error: 'http 500' })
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
