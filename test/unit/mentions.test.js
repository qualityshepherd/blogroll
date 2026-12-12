import { unit as test } from '../testpup.js'
import { readFileSync } from 'node:fs'
import { mentionCandidates, verifyMention, knownMentions, saveMentions, isAppShell, postBody } from '../../worker/mentions.js'
import { makeWeb } from '../helpers/web.js'
import { makeDb, rows } from '../helpers/db.js'

const post = (url, content, extra = {}) => ({ url, title: 't', date: '2026-12-01T00:00:00.000Z', content, ...extra })
const a = href => `<a href="${href}">x</a>`

// mentionCandidates: links in a feed's posts that point at the target

test('mentionCandidates: a post linking the target', t => {
  const found = mentionCandidates('b.com', [post('https://b.com/p', a('https://a.com/hi'), { title: 'Re: hi' })], 'a.com')
  t.deepEqual(found, [{
    fromDomain: 'b.com',
    fromPost: 'https://b.com/p',
    fromTitle: 'Re: hi',
    fromDate: '2026-12-01T00:00:00.000Z',
    toDomain: 'a.com',
    toUrl: 'https://a.com/hi'
  }])
})

test('mentionCandidates: links to anyone else are not ours', t => {
  t.deepEqual(mentionCandidates('b.com', [post('https://b.com/p', a('https://c.com/') + a('https://b.com/self'))], 'a.com'), [])
})

test('mentionCandidates: www and scheme do not matter, the port does', t => {
  const found = mentionCandidates('b.com', [post('https://b.com/p', a('http://www.a.com/x') + a('https://a.com:8080/y'))], 'a.com')
  t.deepEqual(found.map(c => c.toUrl), ['http://www.a.com/x'])
})

test('mentionCandidates: one per page linked, per post', t => {
  const html = a('https://a.com/one') + a('https://a.com/one/') + a('https://a.com/one#top') + a('https://a.com/two')
  t.deepEqual(mentionCandidates('b.com', [post('https://b.com/p', html)], 'a.com').map(c => c.toUrl), ['https://a.com/one', 'https://a.com/two'])
})

test('mentionCandidates: a feed only speaks for posts on its own blog', t => {
  const found = mentionCandidates('b.com', [
    post('https://c.com/not-bs', a('https://a.com/')),
    post('https://www.b.com/fine', a('https://a.com/'))
  ], 'a.com')
  t.deepEqual(found.map(c => c.fromPost), ['https://www.b.com/fine'])
})

test('mentionCandidates: relative post urls resolve against the feed', t => {
  const found = mentionCandidates('b.com', [post('/posts/p', a('https://a.com/'))], 'a.com', 'https://b.com/feed.xml')
  t.is(found[0].fromPost, 'https://b.com/posts/p')
})

test('mentionCandidates: posts without a url or content are skipped', t => {
  t.deepEqual(mentionCandidates('b.com', [post('', a('https://a.com/')), post('https://b.com/p', '')], 'a.com'), [])
})

// verifyMention: the link has to be on the real post page

test('verifyMention: the link is on the page', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ slug: 'p', links: [{ to: 'alice', path: '/posts/hi' }] }] } })
  try {
    const r = await verifyMention({ fromDomain: web.domain('bob'), fromPost: web.post('bob', 'p'), toUrl: `${web.home('alice')}posts/hi/` })
    t.deepEqual(r, { verified: true, error: null })
  } finally { await web.close() }
})

test('verifyMention: the feed said so but the page does not', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ slug: 'p', links: [], feedLinks: ['alice'] }] } })
  try {
    const r = await verifyMention({ fromDomain: web.domain('bob'), fromPost: web.post('bob', 'p'), toUrl: web.home('alice') })
    t.deepEqual(r, { verified: false, error: null })
  } finally { await web.close() }
})

// the feed claims a link the post no longer has; the site's sidebar links
// them anyway. only the post counts
test('verifyMention: a link only in the sidebar is not verified', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ slug: 'p', page: '<html><body><article><p>edited out</p></article><aside><a href="ALICE">my roll</a></aside></body></html>' }] } })
  try {
    web.blogs.bob.posts[0].page = web.blogs.bob.posts[0].page.replace('ALICE', web.home('alice'))
    const r = await verifyMention({ fromDomain: web.domain('bob'), fromPost: web.post('bob', 'p'), toUrl: web.home('alice') })
    t.is(r.verified, false)
  } finally { await web.close() }
})

// plenty of small blogs have no <article> or <main>: then the page is the post
test('verifyMention: a page with no article or main still counts its links', async t => {
  const web = await makeWeb({ alice: {}, bob: { posts: [{ slug: 'p', page: '<html><body><p>see <a href="ALICE">alice</a></p></body></html>' }] } })
  try {
    web.blogs.bob.posts[0].page = web.blogs.bob.posts[0].page.replace('ALICE', web.home('alice'))
    const r = await verifyMention({ fromDomain: web.domain('bob'), fromPost: web.post('bob', 'p'), toUrl: web.home('alice') })
    t.is(r.verified, true)
  } finally { await web.close() }
})

// a post page followed by "related posts", each its own <article>
test('postBody: the first article only, not the related posts after it', t => {
  const body = postBody('<article><p>the post</p></article><section><article><a href="https://other.example/">related</a></article></section>')
  t.is(body, '<p>the post</p>')
})

test('verifyMention: a page we cannot load is not verified, and says why', async t => {
  const web = await makeWeb({ bob: { posts: [{ slug: 'p' }], status: { '/posts/p': 500 } } })
  try {
    const r = await verifyMention({ fromDomain: web.domain('bob'), fromPost: web.post('bob', 'p'), toUrl: 'https://a.com/' })
    t.deepEqual(r, { verified: false, error: 'http 500' })
  } finally { await web.close() }
})

// storage

const row = (n, extra = {}) => ({
  fromDomain: 'b.com',
  fromPost: `https://b.com/${n}`,
  fromTitle: `post ${n}`,
  fromDate: '2026-12-01T00:00:00.000Z',
  toDomain: 'a.com',
  toUrl: 'https://a.com/',
  ...extra
})

test('saveMentions: stores them, and counts only new ones', async t => {
  const db = makeDb()
  t.is(await saveMentions(db, [row(1), row(2)]), 2)
  t.is(await saveMentions(db, [row(2), row(3)]), 1)
  t.deepEqual(rows(db, 'SELECT from_post FROM mentions ORDER BY id').map(r => r.from_post), ['https://b.com/1', 'https://b.com/2', 'https://b.com/3'])
})

test('saveMentions: the same post linking two of your pages is two', async t => {
  const db = makeDb()
  t.is(await saveMentions(db, [row(1), row(1, { toUrl: 'https://a.com/other' })]), 2)
})

test('saveMentions: nothing to save costs nothing', async t => {
  const db = makeDb()
  t.is(await saveMentions(db, []), 0)
  t.is(db.queries, 0)
})

test('saveMentions: big batches are chunked', async t => {
  const db = makeDb()
  t.is(await saveMentions(db, Array.from({ length: 250 }, (_, i) => row(i))), 250)
  t.is(db.queries, 3)
})

test('knownMentions: what we already have for a target, by post and url', async t => {
  const db = makeDb()
  await saveMentions(db, [row(1), row(2, { toDomain: 'z.com', toUrl: 'https://z.com/' })])
  const known = await knownMentions(db, 'a.com')
  t.ok(known.has(row(1)))
  t.falsy(known.has(row(2, { toDomain: 'z.com', toUrl: 'https://z.com/' })))
  t.falsy(known.has(row(3)))
})

test('knownMentions: add one we just saved', async t => {
  const known = await knownMentions(makeDb(), 'a.com')
  t.falsy(known.has(row(1)))
  known.add(row(1))
  t.ok(known.has(row(1)))
})

// a link to discover.brine.dev is discover's mention, not brine.dev's
test('mentionCandidates: subdomains are different sites, both ways', t => {
  const html = a('https://discover.brine.dev/about') + a('https://www.brine.dev/x')
  t.deepEqual(mentionCandidates('b.com', [post('https://b.com/p', html)], 'brine.dev').map(c => c.toUrl), ['https://www.brine.dev/x'])
  t.deepEqual(mentionCandidates('b.com', [post('https://b.com/p', html)], 'discover.brine.dev').map(c => c.toUrl), ['https://discover.brine.dev/about'])
  t.deepEqual(mentionCandidates('b.com', [post('https://b.com/p', a('https://alice.bearblog.dev/'))], 'bearblog.dev'), [])
})

// some blogs are js apps: their post pages are an empty shell until js runs

test('isAppShell: a js app\'s post page is a shell', t => {
  t.ok(isAppShell(readFileSync(new URL('../fixtures/app-shell.post.html', import.meta.url), 'utf8')))
})

test('isAppShell: a real post, or a tiny page with no js, is not', t => {
  t.falsy(isAppShell(`<html><body><article><p>${'words '.repeat(80)}</p></article><script src="/x.js"></script></body></html>`))
  t.falsy(isAppShell('<html><body><p>Short.</p></body></html>'))
  t.falsy(isAppShell(''))
})

test('verifyMention: an app shell page trusts the blog\'s own feed', async t => {
  const web = await makeWeb({ bob: { posts: [{ slug: 'p', page: '<html><body><div id="app">Loading…</div><script src="/app.js"></script></body></html>' }] } })
  try {
    const c = { fromDomain: web.domain('bob'), fromPost: web.post('bob', 'p'), toUrl: 'https://a.com/' }
    t.deepEqual(await verifyMention(c, { feedUrl: web.feed('bob') }), { verified: true, error: null })
    // a feed hosted somewhere else doesn't get to speak for the blog
    t.deepEqual(await verifyMention(c, { feedUrl: 'https://feedpress.me/bob' }), { verified: false, error: null })
  } finally { await web.close() }
})

// an excerpt feed's post is read from its page; only the post itself counts,
// never a sidebar blogroll that links everyone on every page
test('postBody: the article, else main, else nothing', t => {
  const page = '<nav><a href="https://friend.example/">friend</a></nav><article><p><a href="https://a.com/x">x</a></p></article><aside><a href="https://a.com/">roll</a></aside>'
  t.is(postBody(page), '<p><a href="https://a.com/x">x</a></p>')
  t.is(postBody('<main><p>hi</p></main><footer>f</footer>'), '<p>hi</p>')
  t.is(postBody('<div><a href="https://a.com/">sidebar</a></div>'), null)
  t.is(postBody(''), null)
})
